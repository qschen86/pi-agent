/**
 * 消息里的图片按需压缩：缩略图（消息内嵌）与查看图（放大查看器）都转成 WebP，
 * 公网访问时不再整张传原图（截图、生成图动辄数 MB）。原图仍可通过不带 size 的地址读取。
 *
 * - 只处理位图（PNG / JPEG / WebP）；GIF（可能是动图）、SVG 原样返回。
 * - 压缩后反而更大时返回原图。
 * - 结果按「来源键 + 尺寸档位」放在内存 LRU 里，同一张图不重复编码；
 *   同时落到磁盘缓存目录（默认系统临时目录），部署重启后不用重新压缩。来源键里带文件版本，文件改了自然换新键。
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

export type ImageSize = "mini" | "thumb" | "view";
const BOUNDS: Record<ImageSize, { side: number; quality: number }> = {
  // 查看器底部缩略图条：格子最大 56 CSS 像素，按 3 倍屏留余量取 240
  mini: { side: 240, quality: 70 },
  // 内嵌缩略图：消息里最宽约 480 CSS 像素，按 2 倍屏取 960
  thumb: { side: 960, quality: 74 },
  // 放大查看：长边 2560，放大几倍仍清楚；需要像素级细节时查看器里可切原图
  view: { side: 2560, quality: 82 },
};
const COMPRESSIBLE = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_INPUT_PIXELS = 40_000_000;
const CACHE_MAX_BYTES = 64 * 1024 * 1024;
/** 磁盘缓存上限：超过后按最近使用时间删旧的 */
const DISK_MAX_BYTES = 512 * 1024 * 1024;
const DISK_MAX_FILES = 6000;
const PRUNE_INTERVAL_MS = 60_000;
const diskDir = (): string => process.env["PI_AGENT_IMAGE_CACHE_DIR"]?.trim() || join(tmpdir(), "pi-agent-image-cache");

export function imageSizeParam(value: string | undefined | null): ImageSize | undefined {
  return value === "mini" || value === "thumb" || value === "view" ? value : undefined;
}

export interface CompressedImage { bytes: Buffer; mimeType: string; compressed: boolean; originalBytes: number }
const cache = new Map<string, CompressedImage>();
let cacheBytes = 0;
const pending = new Map<string, Promise<CompressedImage>>();
function remember(key: string, value: CompressedImage) {
  if (value.bytes.length > CACHE_MAX_BYTES / 4) return;
  cache.set(key, value);
  cacheBytes += value.bytes.length;
  for (const [k, v] of cache) {
    if (cacheBytes <= CACHE_MAX_BYTES) break;
    cache.delete(k);
    cacheBytes -= v.bytes.length;
  }
}

/* 磁盘缓存文件：第一行是 JSON 元数据，换行后是压缩后的字节；没压缩（压不小 / 不能压）的只记元数据，命中时直接读原图。 */
interface DiskMeta { mimeType: string; compressed: boolean; originalBytes: number }
const diskPath = (cacheKey: string) => join(diskDir(), `${createHash("sha256").update(cacheKey).digest("hex")}.img`);
async function diskRead(cacheKey: string, load: () => Promise<Buffer> | Buffer): Promise<CompressedImage | null> {
  const path = diskPath(cacheKey);
  let raw: Buffer;
  try { raw = await readFile(path); } catch { return null; }
  try {
    const cut = raw.indexOf(10);
    const meta = JSON.parse(raw.subarray(0, cut).toString("utf8")) as DiskMeta;
    if (typeof meta.mimeType !== "string" || typeof meta.originalBytes !== "number") throw new Error("bad meta");
    const now = new Date();
    void utimes(path, now, now).catch(() => {});
    if (!meta.compressed) { const bytes = await load(); return { bytes, mimeType: meta.mimeType, compressed: false, originalBytes: bytes.length }; }
    const bytes = raw.subarray(cut + 1);
    if (!bytes.length) throw new Error("empty");
    return { bytes: Buffer.from(bytes), mimeType: meta.mimeType, compressed: true, originalBytes: meta.originalBytes };
  } catch { void unlink(path).catch(() => {}); return null; }
}
let lastPrune = 0;
async function diskWrite(cacheKey: string, value: CompressedImage) {
  try {
    const dir = diskDir();
    await mkdir(dir, { recursive: true });
    const meta: DiskMeta = { mimeType: value.mimeType, compressed: value.compressed, originalBytes: value.originalBytes };
    const body = Buffer.concat([Buffer.from(`${JSON.stringify(meta)}\n`), value.compressed ? value.bytes : Buffer.alloc(0)]);
    const path = diskPath(cacheKey), tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    await writeFile(tmp, body);
    await rename(tmp, path).catch(async (e) => { await rm(tmp, { force: true }); throw e; });
    if (Date.now() - lastPrune > PRUNE_INTERVAL_MS) { lastPrune = Date.now(); await pruneDisk(); }
  } catch { /* 缓存写不进去只是下次再压缩，不影响这次返回 */ }
}
async function pruneDisk() {
  const dir = diskDir();
  const names = (await readdir(dir)).filter(name => name.endsWith(".img"));
  const files = (await Promise.all(names.map(async name => {
    try { const s = await stat(join(dir, name)); return { name, size: s.size, used: s.mtimeMs }; } catch { return null; }
  }))).filter((f): f is { name: string; size: number; used: number } => !!f).sort((a, b) => b.used - a.used);
  let total = 0, kept = 0;
  for (const f of files) {
    if (kept < DISK_MAX_FILES && total + f.size <= DISK_MAX_BYTES) { kept++; total += f.size; continue; }
    await unlink(join(dir, f.name)).catch(() => {});
  }
}

/**
 * 压缩一张图。`key` 必须能区分文件版本（例如路径 + 修改时间 + 大小），否则会拿到旧缓存。
 * `load` 只在缓存未命中时调用。解码失败时返回原图，不让预览因此变成错误。
 */
export async function compressImage(key: string, mimeType: string, size: ImageSize, load: () => Promise<Buffer> | Buffer): Promise<CompressedImage> {
  if (!COMPRESSIBLE.has(mimeType)) { const bytes = await load(); return { bytes, mimeType, compressed: false, originalBytes: bytes.length }; }
  const cacheKey = `${size}|${key}`;
  const hit = cache.get(cacheKey);
  if (hit) { cache.delete(cacheKey); cache.set(cacheKey, hit); return hit; }
  const running = pending.get(cacheKey);
  if (running) return running;
  const job = (async () => {
    const stored = await diskRead(cacheKey, load);
    if (stored) { remember(cacheKey, stored); return stored; }
    const original = await load();
    const { side, quality } = BOUNDS[size];
    try {
      const bytes = await sharp(original, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize(side, side, { fit: "inside", withoutEnlargement: true })
        .webp({ quality, effort: 3 })
        .toBuffer();
      const result: CompressedImage = bytes.length < original.length
        ? { bytes, mimeType: "image/webp", compressed: true, originalBytes: original.length }
        : { bytes: original, mimeType, compressed: false, originalBytes: original.length };
      remember(cacheKey, result);
      await diskWrite(cacheKey, result);
      return result;
    } catch {
      return { bytes: original, mimeType, compressed: false, originalBytes: original.length };
    }
  })();
  pending.set(cacheKey, job);
  try { return await job; } finally { pending.delete(cacheKey); }
}

/**
 * 响应头：告诉查看器这张图是不是压缩版、原图多大（查看器据此在文件名旁标「已压缩 · WebP 94 KB · 原图 1.2 MB」）。
 * 文件名仍是原文件名（.png 等），所以不能只看名字判断有没有压缩。
 */
export function compressedImageHeaders(out: CompressedImage): Record<string, string> {
  return { "X-Image-Compressed": out.compressed ? "1" : "0", "X-Image-Original-Bytes": String(out.originalBytes) };
}

/**
 * 压缩图的浏览器缓存：可以留着，但每次用前带 If-None-Match 回来核对（授权检查照常跑），
 * 文件没变就回 304，不再整张重传。`key` 同 compressImage 的来源键（带文件版本）。
 */
export const IMAGE_REVALIDATE = "private, no-cache";
export function imageEtag(size: ImageSize, key: string): string {
  return `W/"${size}-${createHash("sha256").update(key).digest("hex").slice(0, 20)}"`;
}

/** 测试用：清掉内存缓存；带 disk 时连磁盘缓存一起清 */
export async function clearImageCache(options: { disk?: boolean } = {}) {
  cache.clear(); cacheBytes = 0;
  if (options.disk) await rm(diskDir(), { recursive: true, force: true });
}
