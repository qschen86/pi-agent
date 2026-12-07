/**
 * 文本归一化、代码块区间提取与安全脱敏预览工具。
 * 全角归一化与安全预览收归 `./l1-core.mjs`，与开源发布门禁共享。
 */
import type { TextRange } from "./types.js";
export { maskPreview, normalizeFullWidth } from "./l1-core.mjs";

/** 提取 Markdown fenced code block（```...```）与行内代码（`...`）区间，用于 code 档位降误报。 */
export function extractCodeRanges(text: string): TextRange[] {
  const ranges: TextRange[] = [];
  const fenceRe = /```[\s\S]*?```/g;
  for (const m of text.matchAll(fenceRe)) {
    if (m.index !== undefined) ranges.push({ start: m.index, end: m.index + m[0].length });
  }
  return ranges;
}

export function isInsideRanges(start: number, end: number, ranges: readonly TextRange[]): boolean {
  for (const r of ranges) {
    if (start >= r.start && end <= r.end) return true;
  }
  return false;
}
