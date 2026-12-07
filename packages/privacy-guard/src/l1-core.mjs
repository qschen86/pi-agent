/**
 * 安全 harness 共享 L1 核心（纯 ESM，零外部依赖）：
 * 同时供 `@pi-agent/privacy-guard`（LLM 可逆脱敏）与 `scripts/lib/public-export.mjs`（开源发布硬门禁）直接复用，
 * 保证身份证 / 银行卡 / 统一社会信用代码 / 手机号 / 保单号与宿主机自定义敏感词库只有一套单一事实来源。
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const VALID_PROVINCES = new Set([
  "11", "12", "13", "14", "15",
  "21", "22", "23",
  "31", "32", "33", "34", "35", "36", "37",
  "41", "42", "43", "44", "45", "46",
  "50", "51", "52", "53", "54",
  "61", "62", "63", "64", "65",
  "71", "81", "82", "91"
]);

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECK_CODES = "10X98765432";

/** GB 11643-1999 18 位公民身份号码校验 */
export function isValidCnIdCard(raw) {
  const id = String(raw).toUpperCase();
  if (!/^\d{17}[\dX]$/.test(id)) return false;
  if (!VALID_PROVINCES.has(id.slice(0, 2))) return false;
  const year = Number(id.slice(6, 10));
  const month = Number(id.slice(10, 12));
  const day = Number(id.slice(12, 14));
  if (year < 1900 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() + 1 !== month || dt.getUTCDate() !== day) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(id[i]) * ID_WEIGHTS[i];
  return ID_CHECK_CODES[sum % 11] === id[17];
}

/** Luhn 模 10 校验（用于 16–19 位银行卡号） */
export function isValidBankCard(raw) {
  const digits = String(raw).replace(/[\s-]/g, "");
  if (!/^\d{16,19}$/.test(digits)) return false;
  if (/^(\d)\1+$/.test(digits)) return false;
  if (digits.startsWith("1234567890")) return false;
  if (!/^(?:62|60|81|4|5[1-5]|2[2-7]|3[457])/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

const USCC_CHARSET = "0123456789ABCDEFGHJKLMNPQRTUWXY";
const USCC_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

/** GB 32100-2015 18 位统一社会信用代码校验 */
export function isValidCnSocialCreditCode(raw) {
  const code = String(raw).toUpperCase();
  if (!/^[0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const idx = USCC_CHARSET.indexOf(code[i]);
    if (idx < 0) return false;
    sum += idx * USCC_WEIGHTS[i];
  }
  const checkIdx = (31 - (sum % 31)) % 31;
  return USCC_CHARSET[checkIdx] === code[17];
}

const DUMMY_PHONES = new Set([
  ["138", "0013", "8000"],
  ["139", "0013", "9000"],
  ["130", "0000", "0000"],
  ["131", "0000", "0000"],
  ["138", "1234", "5678"],
  ["139", "1234", "5678"],
  ["150", "0000", "0000"],
  ["188", "8888", "8888"],
  ["199", "9999", "9999"]
].map((parts) => parts.join("")));

/** 大陆 11 位手机号校验（排除明显占位测试号与重复串） */
export function isValidCnMobile(raw) {
  const digits = String(raw).replace(/[\s-]/g, "").replace(/^\+?86/, "");
  if (!/^1[3-9]\d{9}$/.test(digits)) return false;
  if (DUMMY_PHONES.has(digits)) return false;
  if (/^1[3-9](\d)\1{8}$/.test(digits)) return false;
  return true;
}

const DUMMY_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "test.com",
  "localhost",
  "invalid"
]);

export function isDummyEmail(email) {
  const at = String(email).lastIndexOf("@");
  if (at < 0) return true;
  const domain = String(email).slice(at + 1).toLowerCase();
  return DUMMY_EMAIL_DOMAINS.has(domain) || domain.endsWith(".example") || domain.endsWith(".test");
}

/** 全角 ASCII（U+FF01..U+FF5E）与全角空格（U+3000）1:1 转为半角，保持长度完全一致。 */
export function normalizeFullWidth(text) {
  let changed = false;
  const out = new Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xff01 && code <= 0xff5e) {
      out[i] = String.fromCharCode(code - 0xfee0);
      changed = true;
    } else if (code === 0x3000) {
      out[i] = " ";
      changed = true;
    } else {
      out[i] = text[i];
    }
  }
  return changed ? out.join("") : text;
}

/** 生成用于 UI 面板与审计的安全预览，绝不完整暴露原值。 */
export function maskPreview(original, entityType) {
  const trimmed = String(original).trim();
  if (!trimmed) return "***";

  if (entityType === "PRIVATE_KEY") return "[PEM 私钥]";
  if (entityType === "JWT") return `${trimmed.slice(0, 6)}…***`;
  if (entityType === "EMAIL_ADDRESS") {
    const at = trimmed.indexOf("@");
    if (at > 0) {
      const user = trimmed.slice(0, at);
      const domain = trimmed.slice(at + 1);
      return `${user.slice(0, 1)}***@${domain}`;
    }
  }
  if (entityType === "PHONE_NUMBER") {
    const digits = trimmed.replace(/\D/g, "");
    if (digits.length >= 11) {
      const tail = digits.slice(-11);
      return `${tail.slice(0, 3)}****${tail.slice(-4)}`;
    }
  }
  if (entityType === "CN_ID_CARD") {
    if (trimmed.length === 18) return `${trimmed.slice(0, 4)}**********${trimmed.slice(-4)}`;
  }
  if (entityType === "BANK_CARD") {
    const digits = trimmed.replace(/\D/g, "");
    if (digits.length >= 12) return `${digits.slice(0, 4)} **** **** ${digits.slice(-4)}`;
  }
  if (entityType === "DB_URI") {
    return trimmed.replace(/(:\/\/[^:\s/@]+:)([^@\s/]+)(@)/, "$1****$3");
  }
  if (entityType === "API_KEY" || entityType === "TOKEN" || entityType === "CREDENTIAL") {
    if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****`;
    return `${trimmed.slice(0, 4)}…****`;
  }

  const chars = Array.from(trimmed);
  if (chars.length <= 2) return `${chars[0]}*`;
  if (chars.length <= 4) return `${chars[0]}${"*".repeat(chars.length - 1)}`;
  return `${chars[0]}${"*".repeat(Math.min(6, chars.length - 2))}${chars[chars.length - 1]}`;
}

const ENTITY_LABEL = {
  CN_ID_CARD: "身份证号",
  SOCIAL_CREDIT_CODE: "统一社会信用代码",
  BANK_CARD: "银行卡号",
  POLICY_NUMBER: "保单/合同号",
  PHONE_NUMBER: "手机号",
  CUSTOM_TERM: "自定义敏感词",
  PERSON: "姓名",
  LOCATION: "地址",
  ORGANIZATION: "机构/公司",
  CUSTOM: "敏感信息"
};

const BANK_CONTEXT_RE = /(?:银行卡|储蓄卡|借记卡|信用卡|卡号|收款卡|付款卡|账号|card|credit|debit|bank|account)/i;
const POLICY_CONTEXT_RE = /(?:保单号|保险单号|保单编号|保单|合同号|合同编号|policy(?:\s*(?:no|num|number|id))?)\s*[:：#是为]?\s*([A-Za-z0-9][A-Za-z0-9_-]{7,27})/gi;

const hasAsciiWordChar = (ch) => !!ch && /[A-Za-z0-9_]/.test(ch);
const hasDigitChar = (ch) => !!ch && /\d/.test(ch);
const fingerprintOf = (value) => createHash("sha256").update(String(value)).digest("hex").slice(0, 12);
const contextAround = (text, start, end, radius = 32) =>
  text.slice(Math.max(0, start - radius), Math.min(text.length, end + radius));

function compileLexicon(entries) {
  const terms = [];
  for (const entry of entries ?? []) {
    if (!entry || typeof entry.value !== "string") continue;
    const candidates = [entry.value, ...(Array.isArray(entry.aliases) ? entry.aliases : [])]
      .map((s) => String(s).trim())
      .filter((s) => s.length >= 2);
    for (const raw of candidates) {
      terms.push({
        term: raw,
        lower: raw.toLowerCase(),
        entityType: entry.entityType ?? "CUSTOM_TERM",
        label: typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : undefined,
        caseSensitive: entry.caseSensitive === true,
        asciiOnly: /^[\x20-\x7E]+$/.test(raw)
      });
    }
  }
  terms.sort((a, b) => b.term.length - a.term.length);
  return terms;
}

/**
 * 开源发布专用 L1 扫描（严格档）：
 * 1. 强校验 PII：身份证号（GB 11643）、统一社会信用代码（GB 32100）、银行卡号（Luhn + BIN）、保单/合同号；
 * 2. 宿主机安全 harness 自定义敏感词库（全角归一化 + 边界防误伤 + 仅输出脱敏预览与指纹）。
 */
export function analyzeReleasePii(text, options = {}) {
  if (!text) return [];
  const normalized = normalizeFullWidth(text);
  const lines = normalized.split("\n");
  const hits = [];
  const compiledLexicon = compileLexicon(options.lexicon);

  lines.forEach((line, index) => {
    const lineNo = index + 1;
    // 1. 身份证号
    for (const m of line.matchAll(/(?<![0-9A-Za-z])(\d{17}[\dXx])(?![0-9A-Za-z])/g)) {
      const val = m[1];
      if (!val || !isValidCnIdCard(val)) continue;
      hits.push({
        rule: "cn-id-card",
        entityType: "CN_ID_CARD",
        label: "身份证号（GB 11643）",
        line: lineNo,
        value: val,
        preview: maskPreview(val, "CN_ID_CARD"),
        fingerprint: fingerprintOf(val)
      });
    }

    // 2. 统一社会信用代码
    for (const m of line.matchAll(/(?<![0-9A-Za-z])([0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10})(?![0-9A-Za-z])/g)) {
      const val = m[1];
      if (!val || !isValidCnSocialCreditCode(val)) continue;
      hits.push({
        rule: "cn-social-credit-code",
        entityType: "SOCIAL_CREDIT_CODE",
        label: "统一社会信用代码（GB 32100）",
        line: lineNo,
        value: val,
        preview: maskPreview(val, "SOCIAL_CREDIT_CODE"),
        fingerprint: fingerprintOf(val)
      });
    }

    // 3. 银行卡号（Luhn + 卡组织 BIN，且需分隔符或银行上下文）
    for (const m of line.matchAll(/(?<!\d)((?:\d{4}[\s-]?){3,4}\d{0,4})(?!\d)/g)) {
      const val = (m[1] ?? "").trim();
      if (!val || !isValidBankCard(val)) continue;
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (!/[\s-]/.test(val) && !BANK_CONTEXT_RE.test(contextAround(line, start, end, 32))) continue;
      hits.push({
        rule: "bank-card-number",
        entityType: "BANK_CARD",
        label: "银行卡号（Luhn）",
        line: lineNo,
        value: val,
        preview: maskPreview(val, "BANK_CARD"),
        fingerprint: fingerprintOf(val)
      });
    }

    // 4. 保单 / 合同号
    for (const m of line.matchAll(POLICY_CONTEXT_RE)) {
      const val = m[1];
      if (!val || !/\d{4,}/.test(val)) continue;
      hits.push({
        rule: "cn-policy-number",
        entityType: "POLICY_NUMBER",
        label: "保单/合同号",
        line: lineNo,
        value: val,
        preview: maskPreview(val, "POLICY_NUMBER"),
        fingerprint: fingerprintOf(val)
      });
    }

    // 5. 安全 harness 自定义敏感词库
    if (compiledLexicon.length) {
      const lineLower = line.toLowerCase();
      const occupied = [];
      for (const item of compiledLexicon) {
        const haystack = item.caseSensitive ? line : lineLower;
        const needle = item.caseSensitive ? item.term : item.lower;
        let pos = 0;
        while (pos <= haystack.length - needle.length) {
          const idx = haystack.indexOf(needle, pos);
          if (idx < 0) break;
          const end = idx + needle.length;
          pos = end;
          if (item.asciiOnly && (hasAsciiWordChar(line[idx - 1]) || hasAsciiWordChar(line[end]))) continue;
          if (/^\d+$/.test(needle) && (hasDigitChar(line[idx - 1]) || hasDigitChar(line[end]))) continue;
          if (occupied.some(([s, e]) => idx < e && s < end)) continue;
          occupied.push([idx, end]);
          const matched = line.slice(idx, end);
          const tag = item.label || ENTITY_LABEL[item.entityType] || "自定义敏感词";
          hits.push({
            rule: "privacy-lexicon",
            entityType: item.entityType,
            label: `安全词库（${tag}）`,
            line: lineNo,
            value: matched,
            preview: maskPreview(matched, item.entityType),
            fingerprint: fingerprintOf(matched.toLowerCase()),
            ...(item.label ? { lexiconLabel: item.label } : {})
          });
        }
      }
    }
  });

  return hits;
}

/**
 * 读取宿主机安全 harness 隐私配置中的自定义敏感词库（开源发布强制 fail-closed）：
 * - 配置文件不存在：返回空词库（内置强校验规则仍照常运行）；
 * - 配置文件存在但损坏 / 不可读 / 结构非法：直接抛错阻断开源发布，绝不静默跳过；
 * - 即使聊天脱敏开关 enabled=false 或 profile=off，开源发布仍强制启用该词库。
 */
export function loadHostPrivacyLexicon(configFile) {
  if (!configFile) return { available: false, path: null, lexicon: [] };
  if (!existsSync(configFile)) return { available: false, path: configFile, lexicon: [] };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(configFile, "utf8"));
  } catch (err) {
    throw new Error(`安全 harness 隐私配置无法解析，已中止开源检查：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("安全 harness 隐私配置格式无效（必须是 JSON 对象），已中止开源检查");
  }
  if (parsed.lexicon !== undefined && !Array.isArray(parsed.lexicon)) {
    throw new Error("安全 harness 隐私配置中的 lexicon 必须是数组，已中止开源检查");
  }
  const lexicon = (parsed.lexicon ?? [])
    .filter((e) => e && typeof e === "object" && typeof e.value === "string" && e.value.trim().length >= 2)
    .map((e) => ({
      id: typeof e.id === "string" ? e.id : "",
      value: e.value.trim(),
      ...(Array.isArray(e.aliases) ? { aliases: e.aliases.map((a) => String(a).trim()).filter((a) => a.length >= 2) } : {}),
      ...(typeof e.entityType === "string" ? { entityType: e.entityType } : {}),
      ...(typeof e.label === "string" && e.label.trim() ? { label: e.label.trim() } : {}),
      ...(e.caseSensitive !== undefined ? { caseSensitive: Boolean(e.caseSensitive) } : {})
    }));
  return { available: true, path: configFile, lexicon };
}
