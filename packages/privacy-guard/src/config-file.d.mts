import type { PrivacyConfig } from "./types.js";

type ConfigCode = "PRIVACY_CONFIG_INVALID" | "PRIVACY_CONFIG_UNREADABLE" | "PRIVACY_CONFIG_CHANGED";
export class PrivacyConfigError extends Error {
  readonly code: ConfigCode;
  constructor(code: ConfigCode);
}
export function validatePrivacyConfig(config: unknown): asserts config is Partial<PrivacyConfig>;
export function parsePrivacyConfigJson(bytes: Uint8Array | ArrayBuffer): unknown;
export function readHostPrivacyConfig(file: string): { revision: string; config?: Partial<PrivacyConfig> };
