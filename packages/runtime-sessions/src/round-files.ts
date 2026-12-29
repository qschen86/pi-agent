import { fileURLToPath } from "node:url";
import { posix } from "node:path";
import { directoryHints } from "./image-index.js";
import type { ProjectedEvent } from "./types.js";

/**
 * 轮次目录里每轮挂的「人能直接看的文件」：只收助手回复正文里引用的图片 / 网页 / Markdown / PDF
 * 和生成完成的图片；用户上传的附件、工具输入输出里的路径都不算。
 * 名称取用顺序：链接文字 → 图片说明（同一行引用前面的短说明）→（路由层补）文档标题 → 去掉哈希和随机串的文件名。
 */
export type RoundFileKind = "image" | "html" | "md" | "pdf";
export interface RoundFile {
  path: string;
  kind: RoundFileKind;
  /** 消息里写给人看的名字（链接文字 / 图片说明）；没有时由路由层补文档标题或清洗后的文件名 */
  label?: string;
  /** 兜底名：去掉哈希、随机串后的文件名，带上一级目录 */
  name: string;
  /** 省略了目录的相对路径：同一条消息里另外写过的目录（最近的在前） */
  hints?: string[];
  seq: number;
}

const KINDS: Array<[RegExp, RoundFileKind]> = [
  [/\.(png|jpe?g|gif|webp|svg|avif)$/i, "image"],
  [/\.html?$/i, "html"],
  [/\.(md|markdown|mdx)$/i, "md"],
  [/\.pdf$/i, "pdf"]
];
export function roundFileKind(path: string): RoundFileKind | null {
  for (const [re, kind] of KINDS) if (re.test(path)) return kind;
  return null;
}

const EXT = "png|jpe?g|gif|webp|svg|avif|html?|md|markdown|mdx|pdf";

function cleanPath(raw: string, decode = false): string | null {
  let path = raw.trim().replace(/^<|>$/g, "");
  try {
    if (path.startsWith("file://")) path = fileURLToPath(path);
    else if (decode) path = decodeURIComponent(path);
  } catch { return null; }
  path = path.replace(/[?#].*$/, "").replace(/:\d+(?::\d+)?$/, "");
  if (!path || path.length > 4096 || /[\0\r\n<>|*]|\s&&\s/.test(path) || /^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
  if (!roundFileKind(path)) return null;
  return posix.normalize(path);
}

/** 链接文字 / 图片说明里不像人话的（本身就是路径或文件名）不算名字 */
function readableLabel(raw: string | undefined, path: string): string | undefined {
  const text = String(raw ?? "").replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 60) return undefined;
  if (text === path || text === posix.basename(path) || /[\\/]/.test(text) || new RegExp(`\\.(?:${EXT})$`, "i").test(text)) return undefined;
  return text;
}

/**
 * 同一行、引用前面的短说明（「- **改后 · 手机浅色**：`a.png`」里的「改后 · 手机浅色」）：
 * 从行首或同一行上一个引用 / 代码片段之后算起；前面是一整句话、或说明本身像路径就不算。
 */
function captionBefore(text: string, from: number, index: number, path: string): string | undefined {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  let lead = text.slice(Math.max(lineStart, from), index);
  lead = lead.replace(/^\s*(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+)?/, "").replace(/^[\s，,、；;）)和及与]+/, "");
  lead = lead.replace(/[*_`]+/g, "").trim().replace(/[：:]\s*$/, "").replace(/[（(]\s*$/, "").trim();
  // 「截图：手机 `a.png`」取冒号后面那段
  lead = lead.split(/[：:]/).at(-1)!.trim();
  if (!lead || lead.length > 24 || /[，。；！？,;!?]/.test(lead)) return undefined;
  // 「说明见 `a.md`」「保存在 `x.png`」这类是半句话，不是名字
  if (/(?:见|在|到|于|是|为|看|打开|参考|的)$/.test(lead)) return undefined;
  return readableLabel(lead, path);
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const HASHY = /^(?:[0-9a-f]{7,}|[0-9a-z]{16,}|\d{6,})$/i;
const cleanSegment = (s: string) => s.replace(/^\.+/, "").replace(UUID, "").split(/[-_.\s]+/)
  .filter(part => part && !HASHY.test(part) && !(/\d/.test(part) && /[a-z]/i.test(part) && part.length >= 10)).join("-");
/** 文件名去掉扩展名、哈希、uuid、长随机串和时间戳；带上最近一级能读的目录名（太短的如「rt」跳过，最多往上找三级） */
export function readableFileName(path: string): string {
  const name = cleanSegment(posix.basename(path).replace(/\.[^.]+$/, ""));
  let dir = "";
  for (let at = posix.dirname(path), depth = 0; depth < 3 && at && at !== "." && at !== "/"; at = posix.dirname(at), depth++) {
    const cleaned = cleanSegment(posix.basename(at));
    if (cleaned.length >= 3) { dir = cleaned; break; }
  }
  if (name && dir && dir !== name) return `${dir}/${name}`;
  return name || dir || posix.basename(path);
}

interface Found { path: string; index: number; label?: string }
/** 助手正文里的文件引用：Markdown 链接 / 图片、行内代码、裸路径（与消息里的文件胶囊同一类写法） */
export function deliverableReferences(source: string): Found[] {
  // 代码块里的路径多半是命令和示例，不是交付物；换成等长空白保持位置不变
  const text = source.replace(/```[\s\S]*?(?:```|$)/g, m => m.replace(/[^\n]/g, " "));
  const found: Array<Found & { end: number; caption: boolean }> = [];
  const occupied: Array<[number, number]> = [...text.matchAll(/\b(?!file:)[a-z][a-z0-9+.-]*:\/\/[^\s<>)]+/gi)].map(m => [m.index!, m.index! + m[0].length]);
  const covered = (index: number) => occupied.some(([start, end]) => index >= start && index < end);
  const add = (raw: string, index: number, length: number, decode: boolean, label?: string) => {
    if (covered(index)) return;
    occupied.push([index, index + length]);
    const path = cleanPath(raw, decode);
    if (!path) return;
    found.push({ path, index, end: index + length, caption: !label, ...(label ? { label } : {}) });
  };
  // 链接文字 / 图片 alt 优先；没写或只是文件名时退回同一行前面的说明
  for (const m of text.matchAll(/!?\[([^\]\n]*)\]\((<[^>\n]+>|[^)\s]+)(?:\s+"[^"\n]*")?\)/g)) {
    const path = cleanPath(m[2]!, true);
    add(m[2]!, m.index!, m[0].length, true, path ? readableLabel(m[1], path) : undefined);
  }
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const raw = m[1]!.trim();
    if (/\s/.test(raw) && !raw.startsWith("file://")) continue;
    if (!new RegExp(`\\.(?:${EXT})(?::\\d+(?::\\d+)?)?$`, "i").test(raw)) continue;
    add(raw, m.index!, m[0].length, false);
  }
  const plain = new RegExp(`(?<![\\w:/.])(?:file:\\/\\/\\/|~\\/|\\/|\\.\\.?\\/|[\\w\\u4e00-\\u9fa5.-]+\\/)[^\\s<>"'\`|()\\[\\]，。；！？;,]*?\\.(?:${EXT})(?=$|[\\s，。,;；:：!?！？)\\]}"'\`]|\\.(?=\\s|$))`, "gi");
  for (const m of text.matchAll(plain)) add(m[0], m.index!, m[0].length, false);
  // 说明从同一行上一个引用 / 代码片段 / 链接之后算起
  const bounds = [...occupied, ...[...text.matchAll(/`[^`\n]+`/g)].map(m => [m.index!, m.index! + m[0].length] as [number, number])];
  return found.sort((a, b) => a.index - b.index).map(({ path, index, label, caption }) => {
    const from = Math.max(0, ...bounds.filter(([, end]) => end <= index).map(([, end]) => end));
    const name = label ?? (caption ? captionBefore(text, from, index, path) : undefined);
    return { path, index, ...(name ? { label: name } : {}) };
  });
}

/** 助手回复与生成图片才算「AI 产出」；用户消息、平台通知、工具调用、子 Agent 都不算 */
function producedBy(e: ProjectedEvent): boolean {
  if (e.subagent) return false;
  if (e.kind === "image") return e.image?.status === "completed" && !!e.image.path;
  return e.kind === "message" && e.role === "assistant" && !!e.text;
}

/**
 * 把会话里 AI 产出的文件归到所属轮次：某条事件之前最近的一轮（roundKeys 里的事件）。
 * 同一轮里同一个文件只出现一次，按消息先后（同一条消息里按出现位置）排。
 */
export function roundFiles(events: readonly ProjectedEvent[], roundKeys: ReadonlySet<string>): Map<string, RoundFile[]> {
  const byRound = new Map<string, RoundFile[]>();
  const seen = new Map<string, Set<string>>();
  let round: string | null = null;
  const push = (file: RoundFile) => {
    if (!round) return;
    let set = seen.get(round);
    if (!set) seen.set(round, set = new Set());
    const existing = byRound.get(round);
    if (set.has(file.path)) {
      // 后面的消息给同一个文件写了名字：补上，但位置仍按第一次出现
      const prev = existing?.find(f => f.path === file.path);
      if (prev && !prev.label && file.label) prev.label = file.label;
      return;
    }
    set.add(file.path);
    if (existing) existing.push(file); else byRound.set(round, [file]);
  };
  for (const e of events) {
    if (roundKeys.has(e.key)) { round = e.key; continue; }
    if (!producedBy(e)) continue;
    if (e.kind === "image") {
      const path = cleanPath(e.image!.path!);
      const label = path ? readableLabel(e.image?.prompt, path) : undefined;
      if (path) push({ path, kind: roundFileKind(path)!, name: readableFileName(path), ...(label ? { label } : {}), seq: e.seq });
      continue;
    }
    const text = e.text!;
    const refs = deliverableReferences(text);
    if (!refs.length) continue;
    const hints = directoryHints(text);
    for (const ref of refs) {
      const relative = !/^(?:\/|~\/)/.test(ref.path);
      push({ path: ref.path, kind: roundFileKind(ref.path)!, name: readableFileName(ref.path),
        ...(ref.label ? { label: ref.label } : {}), ...(relative && hints.length ? { hints } : {}), seq: e.seq });
    }
  }
  return byRound;
}
