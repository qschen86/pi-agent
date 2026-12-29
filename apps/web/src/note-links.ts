/**
 * 笔记正文里的链接标题（需求见 docs/requirements/notes-link-titles/）。
 *
 * 正文原样保存；服务端在后台按网址抓一次文章标题，存进记录的 linkTitles：
 * - 键是正文里出现的网址（与前端 notes.js 的 noteUrlSpans 同一条识别规则）；
 * - 值是标题；抓过但没拿到有用标题记空串，之后不再重复抓。
 * 页面拿到标题就把网址显示成「链接图标 + 标题」，没有就显示短链接。
 *
 * 新记的、刚改过的记录排在前面（每次都从最新的记录找下一条），存量记录慢慢补；
 * 一次只抓一个网址，两次之间留间隔，不影响正常使用。
 */
import { loadLinkTitle, previewUrl } from "./link-preview.js";
import type { Note } from "./notes.js";

/** 一条记录最多记几个网址的标题（再多的只显示短链接） */
export const NOTE_LINK_TITLE_MAX = 20;
/** 标题最长字数（抓回来的标题已裁到 240，这里再兜一次） */
export const NOTE_LINK_TITLE_MAX_LENGTH = 240;

// 只认 ASCII 网址字符：中文标点 / 汉字紧跟在网址后面时（「…heji.pro。」「#/notes访问了」）不算进网址。
const URL_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;
const TRAILING = /[.,;:!?'"]$/;

/** 正文里的网址及其位置；前端 noteUrlSpans 与这里逐字一致。 */
export function noteUrlSpans(text: string): Array<{ url: string; start: number; end: number }> {
  const spans: Array<{ url: string; start: number; end: number }> = [];
  for (const match of String(text ?? "").matchAll(URL_PATTERN)) {
    let url = match[0];
    for (;;) {
      if (TRAILING.test(url)) { url = url.slice(0, -1); continue; }
      // 收尾的右括号只在网址里没有对应左括号时去掉：「(见 https://a.com/x)」去掉，「…/Foo_(bar)」保留。
      const close = url.at(-1);
      if (close === ")" || close === "]") {
        const open = close === ")" ? "(" : "[";
        if (url.split(open).length < url.split(close).length) { url = url.slice(0, -1); continue; }
      }
      break;
    }
    if (url.length <= "https://".length) continue;
    spans.push({ url, start: match.index!, end: match.index! + url.length });
  }
  return spans;
}

/** 能在后台抓标题的网址：公网 http(s)、不带账号密码和端口（规则同链接预览）。 */
export function fetchableNoteUrl(url: string): boolean {
  try { previewUrl(url); return true; } catch { return false; }
}

/** 正文里还需要抓标题的网址（去重，按出现顺序，最多 NOTE_LINK_TITLE_MAX 个）。 */
export function pendingNoteUrls(note: Pick<Note, "text" | "linkTitles">): string[] {
  const urls = [...new Set(noteUrlSpans(note.text).map((s) => s.url))].slice(0, NOTE_LINK_TITLE_MAX);
  return urls.filter((url) => fetchableNoteUrl(url) && !Object.prototype.hasOwnProperty.call(note.linkTitles ?? {}, url));
}

/** 只留下正文里还在的网址：改正文删掉链接后，旧标题跟着清掉。 */
export function keepPresentLinkTitles(text: string, titles: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!titles) return undefined;
  const present = new Set(noteUrlSpans(text).map((s) => s.url));
  const kept = Object.fromEntries(Object.entries(titles).filter(([url]) => present.has(url)));
  return Object.keys(kept).length ? kept : undefined;
}

export type LinkTitleStore = {
  list(): readonly Note[];
  get(id: string): Note | undefined;
  update(id: string, patch: { linkTitles: Record<string, string> | null; touch: false }): Note | undefined;
};
export type LinkTitleLoader = (url: string) => Promise<string>;

export class NoteLinkTitles {
  private running = false;
  /** 写入失败（如记录文件损坏禁止覆盖）的记录本进程里不再重试，避免死循环 */
  private readonly skipped = new Set<string>();

  constructor(
    private readonly store: LinkTitleStore,
    private readonly load: LinkTitleLoader = (url) => loadLinkTitle(url),
    private readonly changed: () => void = () => {},
    private readonly options: { gapMs?: number } = {}
  ) {}

  /** 有没抓过标题的网址就开始在后台抓；已经在抓时什么都不做（抓完一条会自己找下一条）。 */
  sync(): void {
    if (this.running || !this.next()) return;
    this.running = true;
    void this.drain().finally(() => { this.running = false; });
  }

  /** 正在后台抓（测试用来等待） */
  get busy(): boolean { return this.running; }

  private next(): Note | undefined {
    // list() 新的在前：新记的、刚改过的记录总是先抓。
    return this.store.list().find((note) => !this.skipped.has(note.id) && pendingNoteUrls(note).length > 0);
  }

  private async drain(): Promise<void> {
    const gap = this.options.gapMs ?? 800;
    for (let note = this.next(); note; note = this.next()) {
      const found: Record<string, string> = {};
      for (const url of pendingNoteUrls(note)) {
        let title = "";
        try { title = (await this.load(url)).slice(0, NOTE_LINK_TITLE_MAX_LENGTH); } catch { /* 抓不到就显示短链接 */ }
        found[url] = title;
        if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
      }
      // 抓的过程中正文可能被改过：按最新正文合并，已删掉的网址不写回。
      const latest = this.store.get(note.id);
      if (!latest) continue;
      const merged = keepPresentLinkTitles(latest.text, { ...(latest.linkTitles ?? {}), ...found });
      // 没有变化 = 抓到的网址都已从正文删掉；正文里新出现的网址下一轮再抓。
      if (JSON.stringify(merged ?? null) === JSON.stringify(latest.linkTitles ?? null)) continue;
      try {
        this.store.update(note.id, { linkTitles: merged ?? null, touch: false });
        this.changed();
      } catch (error) {
        this.skipped.add(note.id);
        console.error("链接标题写入失败", (error as Error).message);
      }
    }
  }
}
