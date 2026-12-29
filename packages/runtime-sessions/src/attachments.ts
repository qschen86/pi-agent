import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import sharp from "sharp";

export const IMAGE_LIMITS = { singleBytes: 10 * 1024 ** 2, totalBytes: 20 * 1024 ** 2, count: 5, pixels: 40_000_000, side: 16384, ttlMs: 24 * 3600000 };
export const FILE_LIMITS = { singleBytes: 30 * 1024 ** 2, totalBytes: 50 * 1024 ** 2, count: 5, ttlMs: 24 * 3600000 };
export type ImageMime = "image/png" | "image/jpeg" | "image/webp";
export type FileMime =
  | "application/pdf"
  | "application/vnd.ms-powerpoint"
  | "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  | "application/msword"
  | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  | "application/vnd.ms-excel"
  | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  | "text/plain"
  | "text/markdown"
  | "text/csv"
  | "application/json";
export type AttachmentMime = ImageMime | FileMime;
export type AttachmentKind = "image" | "file";

export interface FileAttachmentSpec {
  ext: string;
  mime: FileMime;
  label: string;
  magic: "pdf" | "zip" | "ole2" | "utf8";
  inlinePreview?: boolean;
}

export const FILE_ATTACHMENT_SPECS: readonly FileAttachmentSpec[] = [
  { ext: ".pdf", mime: "application/pdf", label: "PDF", magic: "pdf", inlinePreview: true },
  { ext: ".ppt", mime: "application/vnd.ms-powerpoint", label: "PPT", magic: "ole2" },
  { ext: ".pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", label: "PPTX", magic: "zip" },
  { ext: ".doc", mime: "application/msword", label: "DOC", magic: "ole2" },
  { ext: ".docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "DOCX", magic: "zip" },
  { ext: ".xls", mime: "application/vnd.ms-excel", label: "XLS", magic: "ole2" },
  { ext: ".xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", label: "XLSX", magic: "zip" },
  { ext: ".txt", mime: "text/plain", label: "TXT", magic: "utf8", inlinePreview: true },
  { ext: ".md", mime: "text/markdown", label: "MD", magic: "utf8", inlinePreview: true },
  { ext: ".csv", mime: "text/csv", label: "CSV", magic: "utf8", inlinePreview: true },
  { ext: ".json", mime: "application/json", label: "JSON", magic: "utf8", inlinePreview: true }
];

export const ATTACHMENT_ID_RE = /^(?:img|file)-[a-f0-9]{32}$/;
const IMAGE_MIMES = new Set<string>(["image/png", "image/jpeg", "image/webp"]);
const OLE2_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export function isImageMime(mime: string): mime is ImageMime {
  return IMAGE_MIMES.has(mime);
}

export function resolveFileSpec(mime: string, name: string): FileAttachmentSpec | undefined {
  const cleanMime = (mime || "").split(";")[0]!.trim().toLowerCase();
  const ext = extname(name || "").toLowerCase();
  const byExt = ext ? FILE_ATTACHMENT_SPECS.find((s) => s.ext === ext) : undefined;
  const byMime = cleanMime && cleanMime !== "application/octet-stream"
    ? FILE_ATTACHMENT_SPECS.find((s) => s.mime === cleanMime)
    : undefined;
  if (byExt && byMime) {
    if (byExt.magic === byMime.magic) return byExt;
    // Allow text/plain declared for .md/.csv/.json (common across browsers and mobile pickers).
    if (byExt.magic === "utf8" && byMime.magic === "utf8") return byExt;
    return undefined;
  }
  if (byExt && (!cleanMime || cleanMime === "application/octet-stream" || (byExt.magic === "utf8" && cleanMime === "text/plain"))) return byExt;
  return byMime;
}

export function isFileAttachment(a: Partial<Pick<ImageAttachment, "attachmentId" | "kind" | "mimeType">>): boolean {
  if (a.kind === "file") return true;
  if (a.kind === "image") return false;
  if (typeof a.attachmentId === "string" && a.attachmentId.startsWith("file-")) return true;
  return typeof a.mimeType === "string" && a.mimeType.length > 0 && !isImageMime(a.mimeType);
}

function validateFileBytes(bytes: Buffer, spec: FileAttachmentSpec): boolean {
  if (!bytes.length) return false;
  if (spec.magic === "pdf") {
    const head = bytes.subarray(0, Math.min(bytes.length, 1024));
    return head.indexOf(Buffer.from("%PDF-")) >= 0;
  }
  if (spec.magic === "zip") {
    return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06));
  }
  if (spec.magic === "ole2") {
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(OLE2_HEADER);
  }
  // utf8 text: reject embedded NUL bytes and invalid UTF-8 sequences.
  if (bytes.indexOf(0) >= 0) return false;
  try {
    UTF8_DECODER.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export function formatAttachmentBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}

function safeMaterializedFileName(attachmentId: string, originalName: string, fallbackExt: string): string {
  const base = basename(originalName || "file")
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "_")
    .replace(/^\.+/, "")
    .trim();
  const ext = extname(base).toLowerCase();
  const stem = (ext ? base.slice(0, -ext.length) : base).slice(0, 80).replace(/[. ]+$/, "") || "file";
  const finalExt = FILE_ATTACHMENT_SPECS.some((s) => s.ext === ext) ? ext : fallbackExt;
  const shortId = attachmentId.replace(/^(?:file|img)-/, "").slice(0, 8);
  return `${shortId}-${stem}${finalExt}`;
}

export interface ImageAttachment {
  attachmentId: string;
  originalName: string;
  mimeType: AttachmentMime;
  byteSize: number;
  width: number;
  height: number;
  sha256: string;
  expiresAt: string;
  /** 缺省为 "image"（向后兼容旧记录）；"file" 为 PDF / PPT 等非图片文档附件。 */
  kind?: AttachmentKind;
}
export type SessionAttachment = ImageAttachment;
/** sourceSha256：浏览器压缩前原文件的哈希，用于同一张图/同一文件再次添加时免上传。 */
interface Record extends ImageAttachment { owner: string; draftId: string; sessions: string[]; sourceSha256?: string }
export interface DriverImage { mimeType: ImageMime; data: string; sha256: string }
export interface MaterializedSessionFile {
  attachmentId: string;
  originalName: string;
  mimeType: FileMime;
  label: string;
  byteSize: number;
  path: string;
  dir: string;
}
export class AttachmentError extends Error {
  readonly code = "RT_ATTACHMENT";
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 410 | 413 = 400, readonly decodeReason?: string) { super(message); }
}
const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const SHA256 = /^[a-f0-9]{64}$/;

/** Platform-private immutable originals, derived previews and durable owner/session references. */
export class AttachmentStore {
  readonly root: string;
  private readonly dir: string;
  private readonly sessionFilesRoot: string;
  constructor(root: string) {
    this.root = root;
    this.dir = join(root, "attachments");
    this.sessionFilesRoot = join(root, "session-files");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }
  private file(id: string, suffix: string): string {
    if (!ATTACHMENT_ID_RE.test(id)) throw new AttachmentError("附件不存在", 404);
    return join(this.dir, `${id}.${suffix}`);
  }
  private record(id: string): Record {
    const file = this.file(id, "json");
    if (!existsSync(file)) throw new AttachmentError("附件已过期或不存在，请重新添加", 410);
    return JSON.parse(readFileSync(file, "utf8")) as Record;
  }
  private save(r: Record): void {
    const f = this.file(r.attachmentId, "json"), t = `${f}.tmp-${randomUUID()}`;
    writeFileSync(t, JSON.stringify(r), { mode: 0o600 }); renameSync(t, f);
  }
  private public(r: Record): ImageAttachment { const { owner: _o, draftId: _d, sessions: _s, sourceSha256: _h, ...meta } = r; return meta; }
  /** Same bytes share one inode: each attachment keeps its own `${id}.bin` name (older releases still read it),
   *  but duplicates are hard links, so storage is paid once and removing one entry never affects another. */
  private share(from: string, to: string): void {
    try { linkSync(from, to); } catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") throw e; copyFileSync(from, to); }
  }
  /** An existing record whose stored original still verifies against its hash; never trusts a record alone. */
  private intact(r: Record): boolean {
    try {
      const bin = this.file(r.attachmentId, "bin");
      const isFile = isFileAttachment(r);
      if ((!isFile && !existsSync(this.file(r.attachmentId, "webp"))) || statSync(bin).size !== r.byteSize) return false;
      return hash(readFileSync(bin)) === r.sha256;
    } catch { return false; }
  }
  private create(base: Record, name: string, owner: string, draftId: string, sourceSha256?: string): Record {
    const isFile = isFileAttachment(base);
    const id = `${isFile ? "file" : "img"}-${randomUUID().replace(/-/g, "")}`;
    const ttlMs = isFile ? FILE_LIMITS.ttlMs : IMAGE_LIMITS.ttlMs;
    const r: Record = {
      attachmentId: id,
      originalName: name.slice(0, 200),
      mimeType: base.mimeType,
      byteSize: base.byteSize,
      width: base.width,
      height: base.height,
      sha256: base.sha256,
      ...(isFile ? { kind: "file" as const } : {}),
      owner,
      draftId,
      sessions: [],
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      ...(sourceSha256 ? { sourceSha256 } : {})
    };
    const exts = isFile ? ["bin"] : ["bin", "webp"];
    try { for (const ext of exts) this.share(this.file(base.attachmentId, ext), this.file(id, ext)); this.save(r); }
    catch (e) { this.remove(id); throw e; }
    return r;
  }
  /** Re-adding an attachment this owner already uploaded: a new draft entry over the stored bytes, no transfer.
   *  Matches the browser's pre-compression hash or the stored bytes' hash; scoped to the owner so a known
   *  hash never grants access to someone else's attachment. Returns undefined on a miss (caller uploads). */
  reuse(sha256: string, owner: string, draftId: string, name?: string): ImageAttachment | undefined {
    if (!SHA256.test(sha256)) throw new AttachmentError("附件哈希格式不正确");
    if (!owner || !draftId || draftId.length > 120) throw new AttachmentError("缺少附件草稿标识");
    const candidates = this.all().filter(r => r.owner === owner && (r.sourceSha256 === sha256 || r.sha256 === sha256)).sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt));
    for (const base of candidates) {
      if (!this.intact(base)) continue;
      const useName = name && name.trim() ? name.trim() : base.originalName;
      try { return this.public(this.create(base, useName, owner, draftId, base.sourceSha256)); } catch { /* removed meanwhile: try the next one */ }
    }
    return undefined;
  }
  async upload(bytes: Buffer, mime: string, name: string, owner: string, draftId: string, sourceSha256?: string): Promise<ImageAttachment> {
    if (!owner || !draftId || draftId.length > 120) throw new AttachmentError("缺少附件草稿标识");
    const cleanMime = (mime || "").split(";")[0]!.trim().toLowerCase();
    if (isImageMime(cleanMime)) {
      return this.uploadImage(bytes, cleanMime, name, owner, draftId, sourceSha256);
    }
    const spec = resolveFileSpec(cleanMime, name);
    if (!spec) {
      if (cleanMime.startsWith("image/")) throw new AttachmentError("只支持 PNG、JPEG、静态 WebP 格式");
      throw new AttachmentError("不支持的文件格式，支持图片（PNG/JPEG/WebP）与常见文档（PDF/PPT/Word/Excel/TXT/MD/CSV/JSON）");
    }
    return this.uploadFile(bytes, spec, name, owner, draftId, sourceSha256);
  }
  private uploadFile(bytes: Buffer, spec: FileAttachmentSpec, name: string, owner: string, draftId: string, sourceSha256?: string): ImageAttachment {
    if (bytes.length > FILE_LIMITS.singleBytes) throw new AttachmentError("单个文件不能超过 30 MiB", 413);
    if (!bytes.length) throw new AttachmentError("文件内容为空");
    if (!validateFileBytes(bytes, spec)) throw new AttachmentError(`文件内容与 ${spec.label} 格式不符`);
    const source = sourceSha256 && SHA256.test(sourceSha256) ? sourceSha256 : undefined;
    const digest = hash(bytes);
    for (const base of this.all().filter(r => isFileAttachment(r) && r.sha256 === digest && r.mimeType === spec.mime)) {
      if (!this.intact(base)) continue;
      try {
        const r = this.create(base, name || `文件${spec.ext}`, owner, draftId, source ?? digest);
        console.info("[file-upload] " + JSON.stringify({ at: new Date().toISOString(), stage: "deduplicated", attachmentId: r.attachmentId, sharedWith: base.attachmentId, bytes: r.byteSize, mime: r.mimeType }));
        return this.public(r);
      } catch { /* removed meanwhile */ }
    }
    const id = `file-${randomUUID().replace(/-/g, "")}`;
    const r: Record = {
      attachmentId: id,
      originalName: (name || `文件${spec.ext}`).slice(0, 200),
      mimeType: spec.mime,
      byteSize: bytes.length,
      width: 0,
      height: 0,
      sha256: digest,
      kind: "file",
      owner,
      draftId,
      sessions: [],
      expiresAt: new Date(Date.now() + FILE_LIMITS.ttlMs).toISOString(),
      sourceSha256: source ?? digest
    };
    try { writeFileSync(this.file(id, "bin"), bytes, { mode: 0o600 }); this.save(r); }
    catch (e) { this.remove(id); throw e; }
    return this.public(r);
  }
  private async uploadImage(bytes: Buffer, mime: ImageMime, name: string, owner: string, draftId: string, sourceSha256?: string): Promise<ImageAttachment> {
    if (bytes.length > IMAGE_LIMITS.singleBytes) throw new AttachmentError("单图不能超过 10 MiB", 413);
    if (!bytes.length) throw new AttachmentError("只支持 PNG、JPEG、静态 WebP 格式");
    const signature = bytes.subarray(0, 12);
    const format = signature.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? "png" : signature[0] === 255 && signature[1] === 216 ? "jpeg" : signature.toString("ascii",0,4) === "RIFF" && signature.toString("ascii",8,12) === "WEBP" ? "webp" : "";
    if (`image/${format}` !== mime) throw new AttachmentError("图片内容与声明格式不符");
    const source = sourceSha256 && SHA256.test(sourceSha256) ? sourceSha256 : undefined;
    // Identical bytes were already validated and decoded once: link to them instead of decoding and storing again.
    const digest = hash(bytes);
    for (const base of this.all().filter(r => !isFileAttachment(r) && r.sha256 === digest && r.mimeType === mime)) {
      if (!this.intact(base)) continue;
      try {
        const r = this.create(base, name, owner, draftId, source);
        console.info("[image-upload] " + JSON.stringify({ at: new Date().toISOString(), stage: "deduplicated", attachmentId: r.attachmentId, sharedWith: base.attachmentId, bytes: r.byteSize }));
        return this.public(r);
      } catch { /* removed meanwhile */ }
    }
    if (format === "png") {
      for (let off = 8; off + 12 <= bytes.length;) {
        const n = bytes.readUInt32BE(off);
        if (bytes.toString("ascii", off + 4, off + 8) === "acTL") throw new AttachmentError("不支持动图格式");
        if (n > bytes.length - off - 12) break;
        off += n + 12;
      }
    }
    const decode = async (input: Buffer, strict = false) => {
      // JPEG marker warnings can accompany intact pixels. Repair attempts use
      // warning-level validation to reject incomplete scan data, including warnings.
      const img = sharp(input, { limitInputPixels: IMAGE_LIMITS.pixels, failOn: format === "jpeg" && !strict ? "error" : "warning" });
      const m = await img.metadata();
      // A progressive JPEG can render after its first scan while later scans are
      // missing. Strict decoding alone cannot prove its content is complete.
      if (strict && m.isProgressive) throw new AttachmentError("渐进式 JPEG 数据不完整，无法自动修复，请重新导出图片");
      if (m.format !== format || (m.pages ?? 1) > 1) throw new AttachmentError("不支持动图或多页图片格式");
      const width = m.width ?? 0, height = m.height ?? 0;
      if (!width || !height || width > IMAGE_LIMITS.side || height > IMAGE_LIMITS.side || width * height > IMAGE_LIMITS.pixels) throw new AttachmentError("图片尺寸超限（单边 16384，最多 40000000 像素）", 413);
      await img.clone().raw().toBuffer();
      const thumb = await img.rotate().resize(320, 240, { fit: "inside", withoutEnlargement: true }).webp().toBuffer();
      return { width, height, thumb };
    };
    let result: Awaited<ReturnType<typeof decode>>, endMarkerRestored = false;
    try {
      try { result = await decode(bytes); }
      catch (e) {
        if (e instanceof AttachmentError || format !== "jpeg" || !/premature end of JPEG image/.test(String(e)) || bytes.subarray(-2).equals(Buffer.from([255, 217]))) throw e;
        const repaired = Buffer.concat([bytes, Buffer.from([255, 217])]);
        if (repaired.length > IMAGE_LIMITS.singleBytes) throw new AttachmentError("单图不能超过 10 MiB", 413);
        // Adding EOI is lossless only if all scan data is present. No permissive
        // decoding or fabricated pixels: reject any warning in the repaired image.
        result = await decode(repaired, true);
        bytes = repaired; endMarkerRestored = true;
      }
    } catch (e) {
      if (e instanceof AttachmentError) throw e;
      // Byte layout facts only (no pixels): where the last end marker sits and what trails it,
      // so vendor trailers (e.g. vivo "...cameralbum!") can be told apart from truncation.
      const eoi = bytes.lastIndexOf(Buffer.from([255, 217])), tail = bytes.subarray(-24);
      const layout = ` | len=${bytes.length} lastEOI=${eoi} tailHex=${tail.toString("hex")} tailText=${JSON.stringify(tail.toString("latin1").replace(/[^\x20-\x7e]/g, "."))}`;
      throw new AttachmentError(/pixel limit/i.test(String(e)) ? "图片尺寸超限（最多 40000000 像素）" : "图片损坏或无法解码", 400, String(e).slice(0, 300) + layout);
    }
    const { width, height, thumb } = result;
    const id = `img-${randomUUID().replace(/-/g, "")}`;
    const r: Record = { attachmentId: id, originalName: name.slice(0, 200), mimeType: mime, byteSize: bytes.length, width, height, sha256: hash(bytes), owner, draftId, sessions: [], expiresAt: new Date(Date.now() + IMAGE_LIMITS.ttlMs).toISOString(), ...(source ? { sourceSha256: source } : {}) };
    try { writeFileSync(this.file(id, "bin"), bytes, { mode: 0o600 }); writeFileSync(this.file(id, "webp"), thumb, { mode: 0o600 }); this.save(r); }
    catch (e) { this.remove(id); throw e; }
    if (endMarkerRestored) console.info("[image-upload] " + JSON.stringify({ at: new Date().toISOString(), stage: "jpeg_end_marker_restored", attachmentId: id, bytes: bytes.length }));
    return this.public(r);
  }
  read(id: string, owner: string, thumbnail = false, sessionId?: string): { bytes: Buffer; mimeType: AttachmentMime; originalName: string; kind: AttachmentKind } {
    const r = this.record(id);
    const kind: AttachmentKind = isFileAttachment(r) ? "file" : "image";
    if (sessionId ? !r.sessions.includes(sessionId) : r.owner !== owner) throw new AttachmentError("没有附件访问授权", 403);
    if (!r.sessions.length && Date.parse(r.expiresAt) < Date.now()) throw new AttachmentError("附件已过期，请重新添加", 410);
    if (thumbnail && kind === "file") throw new AttachmentError("文档附件无缩略图", 404);
    const f = this.file(id, thumbnail ? "webp" : "bin");
    if (!existsSync(f)) throw new AttachmentError("附件文件缺失", 410);
    const bytes = readFileSync(f);
    if (!thumbnail && (bytes.length !== r.byteSize || hash(bytes) !== r.sha256)) throw new AttachmentError("附件文件损坏", 410);
    return { bytes, mimeType: thumbnail ? "image/webp" : r.mimeType, originalName: r.originalName, kind };
  }
  resolve(ids: unknown, owner: string, sessionId?: string): ImageAttachment[] {
    if (ids === undefined) return [];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) throw new AttachmentError("attachmentIds 必须是附件 ID 数组");
    if (ids.length > FILE_LIMITS.count) throw new AttachmentError("每条消息最多 5 个附件");
    const records = ids.map(id => {
      const r = this.record(id);
      if (r.owner !== owner && !(sessionId && r.sessions.includes(sessionId))) throw new AttachmentError("没有附件绑定授权", 403);
      this.read(id, owner, false, sessionId && r.sessions.includes(sessionId) ? sessionId : undefined);
      return this.public(r);
    });
    const hasFiles = records.some(isFileAttachment);
    const totalLimit = hasFiles ? FILE_LIMITS.totalBytes : IMAGE_LIMITS.totalBytes;
    if (records.reduce((n, r) => n + r.byteSize, 0) > totalLimit) {
      throw new AttachmentError(hasFiles ? "附件总大小不能超过 50 MiB" : "图片总大小不能超过 20 MiB", 413);
    }
    return records;
  }
  /** Accepted deployment messages keep drafts readable through their bounded wait. */
  retainDrafts(ids: unknown, owner: string, sessionId?: string): void {
    for (const item of this.resolve(ids, owner, sessionId)) {
      const record = this.record(item.attachmentId);
      if (!record.sessions.length) {
        record.expiresAt = new Date(Math.max(Date.parse(record.expiresAt), Date.now() + 25 * 3600_000)).toISOString();
        this.save(record);
      }
    }
  }
  attach(ids: string[], owner: string, sessionId: string): void {
    this.resolve(ids, owner, sessionId);
    for (const id of ids) { const r = this.record(id); if (!r.sessions.includes(sessionId)) r.sessions.push(sessionId); this.save(r); }
  }
  /** Only for inputs already published durably by RuntimeStore; they outlive draft TTL. */
  restoreReferences(ids: string[], owner: string, sessionId: string): void {
    for (const id of ids) { const r = this.record(id); if (r.owner !== owner && !r.sessions.includes(sessionId)) throw new AttachmentError("没有附件恢复授权", 403); if (!r.sessions.includes(sessionId)) { r.sessions.push(sessionId); this.save(r); } this.read(id, owner, false, sessionId); }
  }
  images(ids: string[], sessionId: string): DriverImage[] {
    const out: DriverImage[] = [];
    for (const id of ids) {
      const r = this.record(id);
      if (isFileAttachment(r)) continue;
      const b = this.read(id, "", false, sessionId);
      out.push({ mimeType: r.mimeType as ImageMime, sha256: r.sha256, data: b.bytes.toString("base64") });
    }
    return out;
  }
  /** 会话专属只读文件目录：硬链接出带正确后缀的文件供各 Runtime 本地读取，不污染工作区/worktree。 */
  sessionFilesDir(sessionId: string): string {
    if (!/^[a-zA-Z0-9._-]{1,120}$/.test(sessionId)) throw new AttachmentError("会话标识非法", 400);
    return join(this.sessionFilesRoot, sessionId);
  }
  materializeSessionFiles(ids: string[], sessionId: string): MaterializedSessionFile[] {
    const dir = this.sessionFilesDir(sessionId);
    const out: MaterializedSessionFile[] = [];
    for (const id of ids) {
      const r = this.record(id);
      if (!isFileAttachment(r)) continue;
      this.read(id, "", false, sessionId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const spec = resolveFileSpec(r.mimeType, r.originalName);
      const fileName = safeMaterializedFileName(r.attachmentId, r.originalName, spec?.ext ?? ".bin");
      const target = join(dir, fileName);
      const source = this.file(r.attachmentId, "bin");
      if (!existsSync(target)) {
        try { this.share(source, target); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
      }
      out.push({
        attachmentId: r.attachmentId,
        originalName: r.originalName,
        mimeType: r.mimeType as FileMime,
        label: spec?.label ?? "文件",
        byteSize: r.byteSize,
        path: target,
        dir
      });
    }
    return out;
  }
  /** Public metadata only; never includes another session's uploads or draft ownership. */
  listSession(sessionId: string): ImageAttachment[] {
    if (!sessionId) return [];
    return this.all().filter(r => r.sessions.includes(sessionId)).map(r => this.public(r));
  }
  /** Host-only lookup. A known ID never substitutes for ownership or a durable session reference. */
  ownedHistory(owner: string, currentSessionId: string, attachmentId?: string) {
    if (!owner || !currentSessionId) return [];
    const records = attachmentId === undefined ? this.all() : [this.record(attachmentId)];
    return records.flatMap(r => {
      if (r.owner !== owner || !r.sessions.length || r.sessions.includes(currentSessionId)) return [];
      if (attachmentId === undefined && !existsSync(this.file(r.attachmentId, "bin"))) return [];
      return [{ attachment: this.public(r), sessionIds: [...r.sessions] }];
    });
  }
  /** 接续 / 升级（开始改）后将来源会话已关联的附件引用继承到新会话，同时物化文档附件供本地读取。 */
  inheritSession(fromSessionId: string, toSessionId: string): ImageAttachment[] {
    if (!fromSessionId || !toSessionId || fromSessionId === toSessionId) return [];
    const inherited: ImageAttachment[] = [];
    const fileIds: string[] = [];
    for (const r of this.all()) {
      if (!r.sessions.includes(fromSessionId)) continue;
      if (!r.sessions.includes(toSessionId)) {
        r.sessions.push(toSessionId);
        this.save(r);
      }
      inherited.push(this.public(r));
      if (isFileAttachment(r)) fileIds.push(r.attachmentId);
    }
    for (const id of fileIds) {
      try { this.materializeSessionFiles([id], toSessionId); } catch { /* 缺失原件时不阻断其余附件继承 */ }
    }
    return inherited;
  }
  /** 兼容历史已发生的接续 / 升级会话：按 handoff 边集合一次性幂等补齐缺失的会话附件引用。 */
  backfillHandoffReferences(edges: ReadonlyArray<{ from: string; to: string }>): number {
    if (!edges.length) return 0;
    const nextByFrom = new Map<string, string[]>();
    for (const { from, to } of edges) {
      if (!from || !to || from === to) continue;
      const list = nextByFrom.get(from);
      if (list) { if (!list.includes(to)) list.push(to); }
      else nextByFrom.set(from, [to]);
    }
    if (!nextByFrom.size) return 0;
    let added = 0;
    for (const r of this.all()) {
      if (!r.sessions.length) continue;
      const seen = new Set(r.sessions);
      const queue = [...r.sessions];
      const appended: string[] = [];
      while (queue.length) {
        const cur = queue.shift()!;
        for (const to of nextByFrom.get(cur) ?? []) {
          if (seen.has(to)) continue;
          seen.add(to);
          r.sessions.push(to);
          appended.push(to);
          queue.push(to);
        }
      }
      if (appended.length) {
        this.save(r);
        added += appended.length;
        if (isFileAttachment(r)) {
          for (const to of appended) {
            try { this.materializeSessionFiles([r.attachmentId], to); } catch { /* 缺失原件时不阻断启动 */ }
          }
        }
      }
    }
    return added;
  }
  private remove(id: string): void { for (const ext of ["json","bin","webp"]) rmSync(this.file(id, ext), { force: true }); }
  cleanup(now = Date.now()): void {
    for (const r of this.all()) if (!r.sessions.length && Date.parse(r.expiresAt) < now) this.remove(r.attachmentId);
    this.dedupe();
  }
  /** Turns byte-identical copies stored before hard-link sharing (or by a copy fallback) into links. */
  private dedupe(): void {
    const first = new Map<string, Record>();
    for (const r of this.all()) {
      const key = `${isFileAttachment(r) ? "file" : "img"}:${r.sha256}`;
      const base = first.get(key);
      if (!base) { if (this.intact(r)) first.set(key, r); continue; }
      const exts = isFileAttachment(r) ? ["bin"] : ["bin", "webp"];
      try {
        for (const ext of exts) {
          const from = this.file(base.attachmentId, ext), to = this.file(r.attachmentId, ext);
          if (!existsSync(to) || statSync(from).ino === statSync(to).ino) continue;
          if (ext === "bin" && !this.intact(r)) break;
          const tmp = `${to}.tmp-${randomUUID()}`;
          linkSync(from, tmp); renameSync(tmp, to);
        }
      } catch { /* best effort: a failed link leaves the separate copy in place */ }
    }
  }
  removeSession(id: string): void {
    for (const r of this.all()) if (r.sessions.includes(id)) { r.sessions = r.sessions.filter(s => s !== id); if (!r.sessions.length) this.remove(r.attachmentId); else this.save(r); }
    try { rmSync(this.sessionFilesDir(id), { recursive: true, force: true }); } catch { /* best effort */ }
  }
  private all(): Record[] {
    return readdirSync(this.dir).filter(f => /^(?:img|file)-[a-f0-9]{32}\.json$/.test(f)).flatMap(f => { try { return [this.record(f.slice(0, -5))]; } catch { return []; } });
  }
}
