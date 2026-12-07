import type { CustomLexiconEntry, PrivacyEntityType } from "./types.js";

export interface ReleasePiiHit {
  rule: string;
  entityType: string;
  label: string;
  line: number;
  value: string;
  preview: string;
  fingerprint: string;
  lexiconLabel?: string;
}

export interface HostPrivacyLexiconResult {
  available: boolean;
  path: string | null;
  lexicon: CustomLexiconEntry[];
}

export function isValidCnIdCard(raw: string): boolean;
export function isValidBankCard(raw: string): boolean;
export function isValidCnSocialCreditCode(raw: string): boolean;
export function isValidCnMobile(raw: string): boolean;
export function isDummyEmail(email: string): boolean;
export function normalizeFullWidth(text: string): string;
export function maskPreview(original: string, entityType: PrivacyEntityType | string): string;
export function analyzeReleasePii(text: string, options?: { lexicon?: readonly CustomLexiconEntry[] }): ReleasePiiHit[];
export function loadHostPrivacyLexicon(configFile?: string | null): HostPrivacyLexiconResult;
