/**
 * Presidio 兼容识别器集合：
 * 1. BuiltInRuleRecognizer（L1 确定性规则：开发密钥/凭据 + 中国本土强校验 PII）
 * 2. LexiconRecognizer（L1 用户自定义敏感词库）
 * 3. PresidioRemoteRecognizer（可插拔 L2 Microsoft Presidio HTTP Sidecar 适配器）
 */
import { isInsideRanges } from "./normalize.js";
import type {
  AnalyzeInput,
  CustomLexiconEntry,
  PresidioSidecarConfig,
  PrivacyEntityType,
  PrivacyRecognizer,
  RecognizerResult
} from "./types.js";
import {
  isDummyEmail,
  isValidBankCard,
  isValidCnIdCard,
  isValidCnMobile,
  isValidCnSocialCreditCode
} from "./validators.js";

const PLACEHOLDER_RE = /⟪PII:[A-Z0-9_]+:\d+⟫/g;

function hasAsciiWordChar(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9_]/.test(ch);
}

function hasDigitChar(ch: string | undefined): boolean {
  return !!ch && /\d/.test(ch);
}

function contextAround(text: string, start: number, end: number, radius = 28): string {
  return text.slice(Math.max(0, start - radius), Math.min(text.length, end + radius));
}

const BANK_CONTEXT_RE = /(?:银行卡|储蓄卡|借记卡|信用卡|卡号|收款卡|付款卡|账号|card|credit|debit|bank|account)/i;
const POLICY_CONTEXT_RE = /(?:保单号|保险单号|保单编号|保单|合同号|合同编号|policy(?:\s*(?:no|num|number|id))?)\s*[:：#是为]?\s*([A-Za-z0-9][A-Za-z0-9_-]{7,27})/gi;

interface RegexRule {
  id: string;
  entityType: PrivacyEntityType;
  regex: RegExp;
  score: number;
  /** 仅捕获指定分组作为脱敏 span（保留键名/前缀） */
  captureGroup?: number;
  /** 是否在 code 档的代码块内依然生效（凭据类始终生效） */
  allowInCodeFence: boolean;
  /** 仅在哪些档位启用（缺省为 strict/balanced/code 全部） */
  profiles?: readonly ("strict" | "balanced" | "code")[];
  validate?: (value: string, input: AnalyzeInput, start: number, end: number) => boolean;
}

const BUILTIN_RULES: readonly RegexRule[] = [
  // ---------- 1. 私钥与高置信度密钥/令牌 ----------
  {
    id: "pem-private-key",
    entityType: "PRIVATE_KEY",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    score: 0.99,
    allowInCodeFence: true
  },
  {
    id: "anthropic-key",
    entityType: "API_KEY",
    regex: /\bsk-ant-[A-Za-z0-9_-]{16,}/g,
    score: 0.98,
    allowInCodeFence: true
  },
  {
    id: "openai-deepseek-key",
    entityType: "API_KEY",
    regex: /\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{20,}/g,
    score: 0.96,
    allowInCodeFence: true
  },
  {
    id: "github-token",
    entityType: "TOKEN",
    regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    score: 0.98,
    allowInCodeFence: true
  },
  {
    id: "github-fine-grained-token",
    entityType: "TOKEN",
    regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    score: 0.98,
    allowInCodeFence: true
  },
  {
    id: "slack-token",
    entityType: "TOKEN",
    regex: /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
    score: 0.97,
    allowInCodeFence: true
  },
  {
    id: "aws-access-key",
    entityType: "API_KEY",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    score: 0.97,
    allowInCodeFence: true
  },
  {
    id: "google-api-key",
    entityType: "API_KEY",
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    score: 0.96,
    allowInCodeFence: true
  },
  {
    id: "hf-token",
    entityType: "TOKEN",
    regex: /\bhf_[A-Za-z0-9]{24,}\b/g,
    score: 0.96,
    allowInCodeFence: true
  },
  {
    id: "jwt-token",
    entityType: "JWT",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    score: 0.95,
    allowInCodeFence: true
  },
  {
    id: "db-uri-with-password",
    entityType: "DB_URI",
    regex: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqp|mssql):\/\/[^\s"'`<>:@]+:[^\s"'`<>@]+@[^\s"'`<>]+/gi,
    score: 0.96,
    allowInCodeFence: true
  },
  {
    id: "env-secret-assignment",
    entityType: "CREDENTIAL",
    // 只捕获等号/冒号后的值，保留变量名
    regex: /\b(?:[A-Z][A-Z0-9_]*_)?(?:API_KEY|SECRET|SECRET_KEY|ACCESS_KEY|PRIVATE_KEY|TOKEN|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|PASSWORD|PASSWD|CLIENT_SECRET)\s*[=:]\s*["']?([^\s"'`,;{}()[\]⟪⟫]{6,})["']?/g,
    captureGroup: 1,
    score: 0.92,
    allowInCodeFence: true,
    validate: (val) => !/^(?:true|false|null|undefined|none|empty|changeme|placeholder|your[_-]?key|xxx+|\*+)$/i.test(val)
  },
  {
    id: "json-secret-field",
    entityType: "CREDENTIAL",
    regex: /"(?:api_?key|secret|secret_?key|access_?key|token|access_?token|refresh_?token|password|passwd|client_?secret|authorization)"\s*:\s*"([^"⟪⟫]{6,})"/gi,
    captureGroup: 1,
    score: 0.92,
    allowInCodeFence: true,
    validate: (val) => !/^(?:true|false|null|undefined|none|empty|changeme|placeholder|your[_-]?key|xxx+|\*+)$/i.test(val)
  },
  {
    id: "bearer-token",
    entityType: "TOKEN",
    regex: /\bBearer\s+([A-Za-z0-9._~+/-]{16,}=*)/g,
    captureGroup: 1,
    score: 0.94,
    allowInCodeFence: true
  },
  {
    id: "private-ipv4",
    entityType: "PRIVATE_IP",
    regex: /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/g,
    score: 0.85,
    allowInCodeFence: true,
    validate: (val, input) => {
      if (!input.config.enablePrivateIp && input.profile !== "strict") return false;
      return val.split(".").every((part) => Number(part) <= 255);
    }
  },

  // ---------- 2. 中国本土强校验 PII ----------
  {
    id: "cn-id-card",
    entityType: "CN_ID_CARD",
    regex: /(?<![0-9A-Za-z])(\d{17}[\dXx])(?![0-9A-Za-z])/g,
    captureGroup: 1,
    score: 0.96,
    allowInCodeFence: true,
    validate: (val) => isValidCnIdCard(val)
  },
  {
    id: "cn-social-credit-code",
    entityType: "SOCIAL_CREDIT_CODE",
    regex: /(?<![0-9A-Za-z])([0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10})(?![0-9A-Za-z])/g,
    captureGroup: 1,
    score: 0.93,
    allowInCodeFence: true,
    validate: (val) => isValidCnSocialCreditCode(val)
  },
  {
    id: "cn-mobile-phone",
    entityType: "PHONE_NUMBER",
    regex: /(?<!\d)((?:\+?86[\s-]?)?1[3-9]\d(?:[\s-]?\d{4}){2})(?!\d)/g,
    captureGroup: 1,
    score: 0.9,
    allowInCodeFence: true,
    validate: (val, input, start, end) => {
      if (!isValidCnMobile(val)) return false;
      // 避免紧挨字母数字的 ID 片段（如 hex 串或版本号）
      const prev = input.normalizedText[start - 1];
      const next = input.normalizedText[end];
      if (hasAsciiWordChar(prev) || hasAsciiWordChar(next)) return false;
      return true;
    }
  },
  {
    id: "bank-card-number",
    entityType: "BANK_CARD",
    regex: /(?<!\d)((?:\d{4}[\s-]?){3,4}\d{0,4})(?!\d)/g,
    captureGroup: 1,
    score: 0.9,
    allowInCodeFence: true,
    validate: (val, input, start, end) => {
      const cleaned = val.trim();
      if (!isValidBankCard(cleaned)) return false;
      if (input.profile === "strict") return true;
      const hasSeparator = /[\s-]/.test(cleaned);
      if (hasSeparator) return true;
      return BANK_CONTEXT_RE.test(contextAround(input.normalizedText, start, end, 32));
    }
  },
  {
    id: "email-address",
    entityType: "EMAIL_ADDRESS",
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g,
    score: 0.88,
    allowInCodeFence: false,
    validate: (val) => !isDummyEmail(val)
  },
  {
    id: "cn-policy-number",
    entityType: "POLICY_NUMBER",
    regex: POLICY_CONTEXT_RE,
    captureGroup: 1,
    score: 0.91,
    allowInCodeFence: true,
    validate: (val) => /\d{4,}/.test(val)
  }
];

function computeCaptureSpan(match: RegExpExecArray, captureGroup?: number): { start: number; end: number; value: string } | undefined {
  if (!captureGroup) {
    return { start: match.index, end: match.index + match[0].length, value: match[0] };
  }
  const captured = match[captureGroup];
  if (!captured) return undefined;
  // 从匹配末尾往前找捕获值或从开头定位（对于键值对/前缀模式，捕获值位于右侧）
  const offsetInMatch = match[0].lastIndexOf(captured);
  if (offsetInMatch < 0) return undefined;
  const start = match.index + offsetInMatch;
  return { start, end: start + captured.length, value: captured };
}

/** L1 内置规则识别器（零依赖，同步执行） */
export class BuiltInRuleRecognizer implements PrivacyRecognizer {
  readonly id = "builtin-l1-rules";
  readonly tier = "l1" as const;

  analyze(input: AnalyzeInput): RecognizerResult[] {
    if (input.profile === "off") return [];
    const results: RecognizerResult[] = [];
    const text = input.normalizedText;

    for (const rule of BUILTIN_RULES) {
      if (rule.profiles && !rule.profiles.includes(input.profile)) continue;
      const re = new RegExp(rule.regex.source, rule.regex.flags);
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex++;
          continue;
        }
        const span = computeCaptureSpan(m, rule.captureGroup);
        if (!span || !span.value.trim()) continue;
        // 跳过已经被替换为占位符的片段
        if (span.value.includes("⟪PII:") || span.value.includes("⟫")) continue;
        // code 档下，非凭据类规则在代码块内不触发
        if (input.profile === "code" && !rule.allowInCodeFence && isInsideRanges(span.start, span.end, input.codeRanges)) {
          continue;
        }
        if (rule.validate && !rule.validate(span.value, input, span.start, span.end)) continue;
        results.push({
          entityType: rule.entityType,
          start: span.start,
          end: span.end,
          score: rule.score,
          source: "l1-rule",
          ruleId: rule.id
        });
      }
    }
    return results;
  }
}

interface CompiledLexiconTerm {
  term: string;
  normalized: string;
  lower: string;
  entityType: PrivacyEntityType;
  label?: string;
  caseSensitive: boolean;
  asciiOnly: boolean;
}

/** L1 自定义敏感词库识别器（支持个人/家庭、公司/项目词条与别名） */
export class LexiconRecognizer implements PrivacyRecognizer {
  readonly id = "builtin-l1-lexicon";
  readonly tier = "l1" as const;

  private compile(entries: readonly CustomLexiconEntry[]): CompiledLexiconTerm[] {
    const terms: CompiledLexiconTerm[] = [];
    for (const entry of entries) {
      const candidates = [entry.value, ...(entry.aliases ?? [])]
        .map((s) => s.trim())
        .filter((s) => s.length >= 2);
      for (const raw of candidates) {
        terms.push({
          term: raw,
          normalized: raw,
          lower: raw.toLowerCase(),
          entityType: entry.entityType ?? "CUSTOM_TERM",
          label: entry.label,
          caseSensitive: entry.caseSensitive === true,
          asciiOnly: /^[\x20-\x7E]+$/.test(raw)
        });
      }
    }
    // 长词优先，确保「上海市浦东新区XX路」先于「XX路」命中
    terms.sort((a, b) => b.term.length - a.term.length);
    return terms;
  }

  analyze(input: AnalyzeInput): RecognizerResult[] {
    if (input.profile === "off" || !input.config.lexicon.length) return [];
    const compiled = this.compile(input.config.lexicon);
    if (!compiled.length) return [];

    const text = input.normalizedText;
    const textLower = text.toLowerCase();
    const results: RecognizerResult[] = [];

    for (const item of compiled) {
      const haystack = item.caseSensitive ? text : textLower;
      const needle = item.caseSensitive ? item.normalized : item.lower;
      let pos = 0;
      while (pos <= haystack.length - needle.length) {
        const idx = haystack.indexOf(needle, pos);
        if (idx < 0) break;
        const end = idx + needle.length;
        pos = end;
        // 纯 ASCII 敏感词检查边界，避免误伤普通英文单词或代码变量片段
        if (item.asciiOnly) {
          const prev = text[idx - 1];
          const next = text[end];
          if (hasAsciiWordChar(prev) || hasAsciiWordChar(next)) continue;
        }
        // 纯数字词条检查前后数字边界
        if (/^\d+$/.test(needle) && (hasDigitChar(text[idx - 1]) || hasDigitChar(text[end]))) {
          continue;
        }
        results.push({
          entityType: item.entityType,
          start: idx,
          end,
          score: 0.99,
          source: "l1-lexicon",
          ruleId: "custom-lexicon",
          ...(item.label ? { label: item.label } : {})
        });
      }
    }
    return results;
  }
}

const PRESIDIO_ENTITY_MAP: Readonly<Record<string, PrivacyEntityType>> = Object.freeze({
  PERSON: "PERSON",
  NR: "PERSON",
  LOCATION: "LOCATION",
  GPE: "LOCATION",
  ORGANIZATION: "ORGANIZATION",
  ORG: "ORGANIZATION",
  PHONE_NUMBER: "PHONE_NUMBER",
  EMAIL_ADDRESS: "EMAIL_ADDRESS",
  CREDIT_CARD: "BANK_CARD",
  IP_ADDRESS: "PRIVATE_IP",
  CN_ID_CARD: "CN_ID_CARD"
});

/**
 * 可插拔 L2 Microsoft Presidio Sidecar 识别器适配器。
 * 默认关闭；未来部署本地 Presidio Analyzer REST 服务（如 + GLiNER ONNX）后开启即可无缝叠加。
 * 超时或不可达时静默降级返回空结果，不阻断 L1 规则层。
 */
export class PresidioRemoteRecognizer implements PrivacyRecognizer {
  readonly id = "l2-presidio-remote";
  readonly tier = "l2" as const;

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly onDegraded?: (reason: string) => void
  ) {}

  async analyze(input: AnalyzeInput): Promise<RecognizerResult[]> {
    const cfg: PresidioSidecarConfig | undefined = input.config.l2Presidio;
    if (!cfg?.enabled || input.profile === "off" || input.profile === "code") return [];
    const endpoint = (cfg.endpoint ?? "http://127.0.0.1:8789").replace(/\/+$/, "");
    const timeoutMs = cfg.timeoutMs ?? 1500;
    const minScore = cfg.minScore ?? 0.6;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(`${endpoint}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: input.normalizedText,
          language: cfg.language ?? "zh",
          score_threshold: minScore
        }),
        signal: controller.signal
      });
      if (!res.ok) {
        this.onDegraded?.(`presidio HTTP ${res.status}`);
        return [];
      }
      const data = (await res.json()) as unknown;
      if (!Array.isArray(data)) return [];
      const out: RecognizerResult[] = [];
      for (const item of data) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const rawType = typeof rec.entity_type === "string" ? rec.entity_type : typeof rec.entityType === "string" ? rec.entityType : "";
        const start = Number(rec.start);
        const end = Number(rec.end);
        const score = Number(rec.score ?? 0.7);
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > input.rawText.length) continue;
        if (score < minScore) continue;
        const mapped = PRESIDIO_ENTITY_MAP[rawType.toUpperCase()] ?? "CUSTOM";
        out.push({
          entityType: mapped,
          start,
          end,
          score,
          source: "l2-presidio",
          ruleId: `presidio:${rawType}`
        });
      }
      return out;
    } catch (err) {
      this.onDegraded?.((err as Error).message || "presidio unavailable");
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 找出文本中所有已存在占位符的范围，供引擎跳过重复处理 */
export function findPlaceholderRanges(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    if (m.index !== undefined) out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}
