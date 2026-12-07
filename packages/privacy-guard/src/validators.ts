/**
 * 中国本土结构化 PII 强校验器（GB 11643 身份证、Luhn 银行卡、GB 32100 信用代码、大陆手机号）。
 * 实现收归 `./l1-core.mjs`，与开源发布门禁共用单一事实来源。
 */
export {
  isDummyEmail,
  isValidBankCard,
  isValidCnIdCard,
  isValidCnMobile,
  isValidCnSocialCreditCode
} from "./l1-core.mjs";
