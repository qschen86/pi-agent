// 日志脱敏：验证日志会被 AI 读到，里面可能有令牌、口令、私钥。只替换「值」，保留名字和上下文，便于排错。
// 这是第一版：覆盖常见形态，不承诺识别一切；想拦住的是误打印，不是有意藏匿。
const MASK = '[已脱敏]';
const RULES = [
  // 私钥块整段
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, `-----BEGIN PRIVATE KEY----- ${MASK} -----END PRIVATE KEY-----`],
  // Authorization / Bearer / Basic
  [/(\bAuthorization\s*[:=]\s*(?:Bearer|Basic|Token)?\s*)[^\s'",;]+/gi, `$1${MASK}`],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/g, `$1${MASK}`],
  // 常见令牌前缀
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, MASK],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, MASK],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, MASK],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, MASK],
  [/\bnpm_[A-Za-z0-9]{30,}\b/g, MASK],
  // NAME=value / NAME: value，名字里带 密钥类 词
  [/(\b[A-Za-z0-9_.-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL)[A-Za-z0-9_.-]*\s*[=:]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s'",;]+)/gi, `$1${MASK}`],
  // URL 里的口令  scheme://user:pass@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+(@)/gi, `$1${MASK}$2`],
];

export function redact(text) {
  let out = String(text);
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out;
}
export const REDACTION_MASK = MASK;
