/**
 * 同步与流式状态机反脱敏器：
 * - 支持任意字节/字符边界切分的 SSE chunk，不会因 ⟪PII:PHONE:1⟫ 被拆包而漏还原；
 * - 支持 escapeMode="json-string"，在还原进 tool_use / function.arguments 的 JSON fragment 时
 *   自动转义引号、反斜杠与换行，避免破坏 JSON 语法。
 */
import type { SessionPrivacyVault, TurnPrivacyTracker } from "./vault.js";

const PLACEHOLDER_GLOBAL_RE = /⟪PII:[A-Z0-9_]+:\d+⟫/g;
const MAX_PLACEHOLDER_LEN = 64;
const OPEN_CHAR = "⟪";
const CLOSE_CHAR = "⟫";

/** 检查一个不含闭合符的候选前缀是否仍可能是合法占位符 ⟪PII:<TAG>:<N>⟫ 的前缀 */
function isValidPlaceholderPrefix(candidate: string): boolean {
  if (candidate.length === 0 || candidate.length >= MAX_PLACEHOLDER_LEN) return false;
  if (candidate[0] !== OPEN_CHAR) return false;
  const fixedPrefix = "⟪PII:";
  if (candidate.length <= fixedPrefix.length) {
    return fixedPrefix.startsWith(candidate);
  }
  if (!candidate.startsWith(fixedPrefix)) return false;
  const rest = candidate.slice(fixedPrefix.length);
  return /^[A-Z0-9_]+(?::\d*)?$/.test(rest);
}

function formatReplacement(original: string, escapeMode: "raw" | "json-string"): string {
  if (escapeMode === "json-string") {
    return JSON.stringify(original).slice(1, -1);
  }
  return original;
}

export interface DeanonymizeResult {
  text: string;
  restoredCount: number;
  unrestoredCount: number;
}

/** 同步文本还原 */
export function deanonymizeText(
  text: string,
  vault: SessionPrivacyVault,
  options: { tracker?: TurnPrivacyTracker; escapeMode?: "raw" | "json-string" } = {}
): DeanonymizeResult {
  if (!text || !text.includes(OPEN_CHAR)) {
    return { text, restoredCount: 0, unrestoredCount: 0 };
  }
  const escapeMode = options.escapeMode ?? "raw";
  let restoredCount = 0;
  let unrestoredCount = 0;
  const out = text.replace(PLACEHOLDER_GLOBAL_RE, (token) => {
    const entry = vault.lookup(token);
    if (entry) {
      restoredCount += 1;
      options.tracker?.recordRestored(1);
      return formatReplacement(entry.original, escapeMode);
    }
    unrestoredCount += 1;
    options.tracker?.recordUnrestored(1);
    return token;
  });
  return { text: out, restoredCount, unrestoredCount };
}

/** 递归还原结构化 JSON 对象/数组里的全部字符串值（如 tool_use.input、model-port 结构化输出） */
export function deanonymizeJsonValue<T>(
  value: T,
  vault: SessionPrivacyVault,
  tracker?: TurnPrivacyTracker
): { value: T; restoredCount: number; unrestoredCount: number } {
  let restoredCount = 0;
  let unrestoredCount = 0;

  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      const r = deanonymizeText(node, vault, { tracker });
      restoredCount += r.restoredCount;
      unrestoredCount += r.unrestoredCount;
      return r.text;
    }
    if (Array.isArray(node)) {
      return node.map(walk);
    }
    if (node && typeof node === "object") {
      const obj = node as Record<string, unknown>;
      const next: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        const rk = deanonymizeText(k, vault, { tracker });
        restoredCount += rk.restoredCount;
        unrestoredCount += rk.unrestoredCount;
        next[rk.text] = walk(v);
      }
      return next;
    }
    return node;
  };

  return { value: walk(value) as T, restoredCount, unrestoredCount };
}

/**
 * 流式增量反脱敏器（用于 SSE chunk）。
 * 正常文本零延迟透传；仅当遇到 ⟪ 时暂存极短前缀，闭合或判定非法立即输出。
 */
export class StreamingDeanonymizer {
  private buffer = "";
  private restored = 0;
  private unrestored = 0;
  private readonly escapeMode: "raw" | "json-string";

  constructor(
    private readonly vault: SessionPrivacyVault,
    private readonly options: { tracker?: TurnPrivacyTracker; escapeMode?: "raw" | "json-string" } = {}
  ) {
    this.escapeMode = options.escapeMode ?? "raw";
  }

  get restoredCount(): number {
    return this.restored;
  }

  get unrestoredCount(): number {
    return this.unrestored;
  }

  push(chunk: string): string {
    if (!chunk) return "";
    const data = this.buffer + chunk;
    this.buffer = "";
    let out = "";
    let i = 0;

    while (i < data.length) {
      const openIdx = data.indexOf(OPEN_CHAR, i);
      if (openIdx < 0) {
        out += data.slice(i);
        break;
      }
      if (openIdx > i) {
        out += data.slice(i, openIdx);
      }
      const closeIdx = data.indexOf(CLOSE_CHAR, openIdx + 1);
      if (closeIdx >= 0 && closeIdx - openIdx + 1 <= MAX_PLACEHOLDER_LEN) {
        const token = data.slice(openIdx, closeIdx + 1);
        if (/^⟪PII:[A-Z0-9_]+:\d+⟫$/.test(token)) {
          const entry = this.vault.lookup(token);
          if (entry) {
            this.restored += 1;
            this.options.tracker?.recordRestored(1);
            out += formatReplacement(entry.original, this.escapeMode);
          } else {
            this.unrestored += 1;
            this.options.tracker?.recordUnrestored(1);
            out += token;
          }
          i = closeIdx + 1;
          continue;
        }
        // 包含 ⟪...⟫ 但不是占位符：放行当前 ⟪，继续扫描后续字符（以防里面嵌套了真实 ⟪PII:...⟫）
        out += OPEN_CHAR;
        i = openIdx + 1;
        continue;
      }

      // 没有在合理长度内遇到闭合 ⟫：检查尾部是否可能是被拆包的合法占位符前缀
      const tail = data.slice(openIdx);
      if (isValidPlaceholderPrefix(tail)) {
        this.buffer = tail;
        break;
      }
      // 确定不是合法前缀，放行当前 ⟪ 并前进 1 字符
      out += OPEN_CHAR;
      i = openIdx + 1;
    }

    return out;
  }

  /** 流结束或 content_block_stop 时释放未闭合缓冲区 */
  flush(): string {
    if (!this.buffer) return "";
    const rest = this.buffer;
    this.buffer = "";
    return rest;
  }
}
