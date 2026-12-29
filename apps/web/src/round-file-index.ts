/**
 * 轮次目录的文件胶囊：服务端补齐两件事。
 * 1. 只留点得开的：定位 + 授权与点开预览同一套判断（previewFileHead），读不到的不进目录。
 * 2. 名字：消息里没写链接文字 / 图片说明的 Markdown / 网页，读文件开头取第一个标题 / <title>；再没有就用清洗过的文件名。
 * 结果按「工作目录 + 路径 + 目录提示」缓存一会儿，目录反复打开不重复扫盘。
 */
import { previewFileHead, type FileScope } from './file-preview.js';

export interface RoundFileInput { path: string; kind: 'image' | 'html' | 'md' | 'pdf'; label?: string; name: string; hints?: string[]; seq: number }
export interface RoundFileOutput { path: string; kind: RoundFileInput['kind']; name: string; hints?: string[]; seq: number }

const TITLE_HEAD_BYTES = 32 * 1024;
const CACHE_MS = 2 * 60 * 1000;
/** 读不到的只记一小会儿：刚生成的文件、刚改的授权很快能看到（与 file-check 的预检缓存同量级） */
const CACHE_BAD_MS = 10 * 1000;
const CACHE_MAX = 2000;
const CONCURRENCY = 8;
/** 一次请求最多核对这么多个文件（长会话按最近的优先，更早的不核对、按消息里的名字直接列） */
const CHECK_MAX = 300;

const cache = new Map<string, { at: number; ok: boolean; title?: string }>();

/** Markdown 第一个标题（frontmatter 的 title 优先）；网页的 <title>，没有就第一个 <h1> */
export function documentTitle(kind: 'html' | 'md', head: string): string | undefined {
  let title: string | undefined;
  if (kind === 'md') {
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
    title = front ? /^title:\s*["']?(.+?)["']?\s*$/m.exec(front[1]!)?.[1] : undefined;
    const body = front ? head.slice(front[0].length) : head;
    title ||= /^#{1,6}[ \t]+(.+?)[ \t#]*$/m.exec(body.replace(/```[\s\S]*?```/g, ''))?.[1];
  } else {
    title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] || /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(head)?.[1];
    title = title?.replace(/<[^>]+>/g, '');
  }
  const text = (title || '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' } as Record<string, string>)[e]!)
    .replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 60) : undefined;
}

async function inspect(scope: FileScope, file: RoundFileInput): Promise<{ ok: boolean; title?: string }> {
  const wantTitle = !file.label && (file.kind === 'md' || file.kind === 'html');
  const key = `${scope.workspace}\0${file.path}\0${(file.hints || []).join('\n')}\0${wantTitle ? 't' : ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (hit.ok ? CACHE_MS : CACHE_BAD_MS)) return hit;
  const found = await previewFileHead(scope, file.path, file.hints || [], wantTitle ? TITLE_HEAD_BYTES : 0);
  const title = found && wantTitle ? documentTitle(file.kind as 'html' | 'md', found.head.toString('utf8')) : undefined;
  const result = { at: Date.now(), ok: !!found, ...(title ? { title } : {}) };
  cache.delete(key); cache.set(key, result);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return result;
}

/** 按轮核对并定名；返回的 name 已是最终显示的可读名称 */
export async function resolveRoundFiles<T extends { files?: RoundFileInput[] }>(scope: FileScope, items: T[]): Promise<Array<Omit<T, 'files'> & { files?: RoundFileOutput[] }>> {
  const all = items.flatMap(item => item.files || []);
  const checked = new Set(all.slice(-CHECK_MAX));
  const results = new Map<RoundFileInput, { ok: boolean; title?: string }>();
  const queue = [...checked];
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (let file = queue.shift(); file; file = queue.shift()) results.set(file, await inspect(scope, file).catch(() => ({ ok: true })));
  }));
  return items.map(({ files, ...rest }) => {
    if (!files?.length) return rest;
    const out = files.flatMap(file => {
      const r = results.get(file);
      if (r && !r.ok) return [];
      return [{ path: file.path, kind: file.kind, name: file.label || r?.title || file.name, ...(file.hints?.length ? { hints: file.hints } : {}), seq: file.seq }];
    });
    return out.length ? { ...rest, files: out } : rest;
  });
}
