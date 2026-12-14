import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, expect, it } from "vitest";
import { AttachmentStore, FILE_LIMITS, IMAGE_LIMITS } from "../src/attachments.js";
import { sessionImageIndex } from "../src/image-index.js";
const dirs: string[] = [];
const store = () => { const d = mkdtempSync(join(tmpdir(), "v34-images-")); dirs.push(d); return new AttachmentStore(d); };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
export const png = () => sharp({ create: { width: 32, height: 24, channels: 3, background: "red" } }).png().toBuffer();
it("repairs only a missing JPEG end marker and still rejects missing scan data", async () => {
  const s = store();
  const jpeg = await sharp({ create: { width: 320, height: 240, channels: 3, background: "red" } }).jpeg().toBuffer();
  const a = await s.upload(jpeg.subarray(0, jpeg.length - 2), "image/jpeg", "phone.jpg", "o", "d");
  expect(s.read(a.attachmentId, "o").bytes).toEqual(jpeg);
  expect(a.byteSize).toBe(jpeg.length);
  await expect(s.upload(jpeg.subarray(0, jpeg.length - 10), "image/jpeg", "truncated.jpg", "o", "d")).rejects.toThrow(/损坏|解码/);
  await expect(s.upload(jpeg.subarray(0, jpeg.length - 100), "image/jpeg", "truncated.jpg", "o", "d")).rejects.toThrow(/损坏|解码/);
  const progressive = await sharp({ create: { width: 320, height: 240, channels: 3, background: "red" } }).jpeg({ progressive: true }).toBuffer();
  const secondScan = progressive.indexOf(Buffer.from([255, 218]), progressive.indexOf(Buffer.from([255, 218])) + 2);
  expect(secondScan).toBeGreaterThan(0);
  await expect(s.upload(progressive.subarray(0, secondScan), "image/jpeg", "incomplete-progressive.jpg", "o", "d")).rejects.toThrow(/完整|损坏|解码/);
  await expect(s.upload(progressive, "image/jpeg", "valid-progressive.jpg", "o", "d")).resolves.toMatchObject({ width: 320, height: 240 });
});
it("accepts a fully decodable JPEG with recoverable marker warnings while rejecting truncated pixels", async () => {
  const s = store();
  const original = await sharp({ create: { width: 320, height: 240, channels: 3, background: "red" } }).jpeg().toBuffer();
  const compatible = Buffer.concat([original.subarray(0, 2), Buffer.from([0, 0, 0, 0]), original.subarray(2)]);
  const a = await s.upload(compatible, "image/jpeg", "phone.jpg", "o", "d");
  expect(a).toMatchObject({ width: 320, height: 240, mimeType: "image/jpeg" });
  expect((await sharp(s.read(a.attachmentId, "o", true).bytes).metadata()).format).toBe("webp");
  await expect(s.upload(original.subarray(0, original.length - 100), "image/jpeg", "broken.jpg", "o", "d")).rejects.toThrow(/损坏|解码/);
});
it("preserves validated image bytes and generates a separate thumbnail; rejects foreign owners", async () => {
  const s = store(), bytes = await png(), a = await s.upload(bytes, "image/png", "<图>.png", "owner", "draft-1");
  expect(a).toMatchObject({ mimeType: "image/png", width: 32, height: 24, byteSize: bytes.length });
  expect(s.read(a.attachmentId, "owner").bytes).toEqual(bytes);
  expect((await sharp(s.read(a.attachmentId, "owner", true).bytes).metadata()).format).toBe("webp");
  expect(() => s.resolve([a.attachmentId], "other")).toThrow(/授权/);
  expect(() => s.read("../../etc/passwd", "owner")).toThrow();
});
it("rejects forged MIME, broken pixels, SVG, oversized bytes and dimensions", async () => {
  const s = store(), bytes = await png();
  await expect(s.upload(bytes, "image/jpeg", "x.jpg", "o", "d")).rejects.toThrow(/格式/);
  await expect(s.upload(bytes.subarray(0, 50), "image/png", "x.png", "o", "d")).rejects.toThrow(/损坏|解码/);
  await expect(s.upload(Buffer.from("<svg/>"), "image/svg+xml", "x.svg", "o", "d")).rejects.toThrow(/格式/);
  await expect(s.upload(Buffer.alloc(IMAGE_LIMITS.singleBytes + 1), "image/png", "x.png", "o", "d")).rejects.toThrow(/10 MiB/);
  const big = await sharp({ create: { width: 16385, height: 1, channels: 3, background: "red" } }).png().toBuffer();
  await expect(s.upload(big, "image/png", "big.png", "o", "d")).rejects.toThrow(/尺寸/);
});
it("expires unused drafts but keeps durable message references and deletes unreferenced files", async () => {
  const s = store(), bytes = await png();
  const a = await s.upload(bytes, "image/png", "a.png", "o", "d"), b = await s.upload(bytes, "image/png", "b.png", "o", "d");
  s.attach([a.attachmentId], "o", "rt-1");
  s.cleanup(Date.now() + 25 * 3600000);
  expect(s.read(a.attachmentId, "different", false, "rt-1").bytes).toEqual(bytes);
  expect(() => s.resolve([b.attachmentId], "o")).toThrow(/过期|不存在/);
  const restored = new AttachmentStore(s.root);
  expect(restored.read(a.attachmentId, "o", false, "rt-1").bytes).toEqual(bytes);
  s.removeSession("rt-1");
  expect(() => s.read(a.attachmentId, "o")).toThrow();
});
it("enforces count and order, retains same-file separate entries, and verifies immutable content", async () => {
  const s = store(), bytes = await png(), a = await s.upload(bytes, "image/png", "a.png", "o", "d");
  expect(() => s.resolve(Array(6).fill(a.attachmentId), "o")).toThrow(/5/);
  const b = await s.upload(bytes, "image/png", "b.png", "o", "d");
  expect(b.attachmentId).not.toBe(a.attachmentId);
  expect(s.resolve([b.attachmentId, a.attachmentId], "o").map(x => x.attachmentId)).toEqual([b.attachmentId, a.attachmentId]);
  writeFileSync(join(s.root, "attachments", `${a.attachmentId}.bin`), Buffer.from("tamper"));
  expect(() => s.resolve([a.attachmentId], "o")).toThrow(/损坏/);
});
it("rejects animated PNG chunks instead of silently accepting the first frame", async () => {
  const s=store(), original=await png();
  const chunk=Buffer.alloc(20);chunk.writeUInt32BE(8,0);chunk.write("acTL",4,"ascii");chunk.writeUInt32BE(2,8);
  const animated=Buffer.concat([original.subarray(0,33),chunk,original.subarray(33)]);
  await expect(s.upload(animated,"image/png","animated.png","o","d")).rejects.toThrow(/动图/);
});
it("restores an accepted same-session reuse by another controller without granting a new session", async () => {
  const s=store(), a=await s.upload(await png(),"image/png","a.png","owner-a","d");
  s.attach([a.attachmentId],"owner-a","rt-1");
  expect(s.resolve([a.attachmentId],"owner-b","rt-1")).toHaveLength(1);
  expect(()=>s.restoreReferences([a.attachmentId],"owner-b","rt-1")).not.toThrow();
  expect(()=>s.restoreReferences([a.attachmentId],"owner-b","rt-2")).toThrow(/授权/);
});
it("records the byte layout of an undecodable JPEG so vendor trailers can be diagnosed", async () => {
  const s = store();
  const jpeg = await sharp({ create: { width: 320, height: 240, channels: 3, background: "red" } }).jpeg().toBuffer();
  const json = Buffer.from('vivo{"type":"fastshot"}'), len = Buffer.alloc(4); len.writeUInt32BE(json.length - 4);
  const bad = Buffer.concat([jpeg.subarray(0, jpeg.length - 40), json, len, Buffer.from("cameralbum!")]);
  const err = await s.upload(bad, "image/jpeg", "vivo.jpg", "o", "d").catch(e => e);
  expect(err.message).toMatch(/损坏|解码/);
  expect(err.decodeReason).toMatch(/lastEOI=-1/);
  expect(err.decodeReason).toContain("cameralbum!");
});

it("retains accepted deployment images across draft expiration without granting another actor access", async () => {
  const s = store(), a = await s.upload(await png(), 'image/png', 'wait.png', 'alice', 'draft');
  expect(() => s.retainDrafts([a.attachmentId], 'bob')).toThrow(/授权/);
  s.retainDrafts([a.attachmentId], 'alice');
  s.cleanup(Date.now() + 24.5 * 3600_000);
  expect(new AttachmentStore(s.root).resolve([a.attachmentId], 'alice')).toHaveLength(1);
  s.cleanup(Date.now() + 26 * 3600_000);
  expect(() => s.read(a.attachmentId, 'alice')).toThrow();
});

it("stores byte-identical uploads once (hard links) while keeping separate, independently removable entries", async () => {
  const s = store(), bytes = await png(), dir = join(s.root, "attachments");
  const a = await s.upload(bytes, "image/png", "a.png", "o", "d"), b = await s.upload(bytes, "image/png", "b.png", "other", "d2");
  expect(b.attachmentId).not.toBe(a.attachmentId);
  expect(b).toMatchObject({ originalName: "b.png", sha256: a.sha256, width: 32, height: 24 });
  for (const ext of ["bin", "webp"]) expect(statSync(join(dir, `${b.attachmentId}.${ext}`)).ino).toBe(statSync(join(dir, `${a.attachmentId}.${ext}`)).ino);
  expect(() => s.read(b.attachmentId, "o")).toThrow(/授权/);
  s.attach([a.attachmentId], "o", "rt-1");
  s.removeSession("rt-1");
  expect(() => s.read(a.attachmentId, "o")).toThrow();
  expect(s.read(b.attachmentId, "other").bytes).toEqual(bytes);
  expect((await sharp(s.read(b.attachmentId, "other", true).bytes).metadata()).format).toBe("webp");
});
it("reuses an owner's stored image by its pre-compression hash without new bytes, never across owners", async () => {
  const s = store(), bytes = await png(), source = createHash("sha256").update("original phone jpeg").digest("hex");
  const a = await s.upload(bytes, "image/png", "photo.webp", "o", "d", source);
  expect(a).not.toHaveProperty("sourceSha256");
  const r = s.reuse(source, "o", "d2")!;
  expect(r).toMatchObject({ originalName: "photo.webp", sha256: a.sha256, byteSize: a.byteSize });
  expect(r.attachmentId).not.toBe(a.attachmentId);
  expect(s.read(r.attachmentId, "o").bytes).toEqual(bytes);
  expect(s.reuse(a.sha256, "o", "d3")).toBeDefined();
  expect(s.reuse(source, "intruder", "d")).toBeUndefined();
  expect(s.reuse("0".repeat(64), "o", "d")).toBeUndefined();
  expect(() => s.reuse("not-a-hash", "o", "d")).toThrow(/哈希/);
  // Still reusable after the first entry went away, and a corrupted copy is never handed out.
  s.cleanup(Date.now() + 25 * 3600000);
  const fresh = await s.upload(bytes, "image/png", "photo.webp", "o", "d", source);
  writeFileSync(join(s.root, "attachments", `${fresh.attachmentId}.bin`), Buffer.from("tamper"));
  expect(s.reuse(source, "o", "d4")).toBeUndefined();
});
it("collapses byte-identical copies stored before sharing into links on cleanup", async () => {
  const s = store(), bytes = await png(), dir = join(s.root, "attachments");
  const a = await s.upload(bytes, "image/png", "a.png", "o", "d"), b = await s.upload(bytes, "image/png", "b.png", "o", "d");
  for (const ext of ["bin", "webp"]) { const f = join(dir, `${b.attachmentId}.${ext}`), copy = readFileSync(f); rmSync(f); writeFileSync(f, copy); }
  expect(statSync(join(dir, `${b.attachmentId}.bin`)).ino).not.toBe(statSync(join(dir, `${a.attachmentId}.bin`)).ino);
  s.cleanup();
  for (const ext of ["bin", "webp"]) expect(statSync(join(dir, `${b.attachmentId}.${ext}`)).ino).toBe(statSync(join(dir, `${a.attachmentId}.${ext}`)).ino);
  expect(s.read(b.attachmentId, "o").bytes).toEqual(bytes);
});

it("uploads, validates, deduplicates, reuses and materializes PDF/PPT/office/text file attachments", async () => {
  const s = store();
  const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
  const pptx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("fake-pptx-zip-body")]);
  const ppt = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from("fake-ole2-ppt")]);
  const md = Buffer.from("# 汇报大纲\n- 第一页\n", "utf8");

  const aPdf = await s.upload(pdf, "application/pdf", "方案.pdf", "o", "d1");
  // Mobile file managers often send application/octet-stream for .pptx
  const aPptx = await s.upload(pptx, "application/octet-stream", "../Q3汇报.pptx", "o", "d1");
  const aPpt = await s.upload(ppt, "application/vnd.ms-powerpoint", "旧版.ppt", "o", "d1");
  const aMd = await s.upload(md, "text/plain", "notes.md", "o", "d1");

  expect(aPdf).toMatchObject({ kind: "file", mimeType: "application/pdf", originalName: "方案.pdf", width: 0, height: 0 });
  expect(aPdf.attachmentId).toMatch(/^file-[a-f0-9]{32}$/);
  expect(aPptx).toMatchObject({ kind: "file", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
  expect(aPpt).toMatchObject({ kind: "file", mimeType: "application/vnd.ms-powerpoint" });
  expect(aMd).toMatchObject({ kind: "file", mimeType: "text/markdown" });

  // No thumbnail for document attachments; driver images() skips file attachments.
  expect(() => s.read(aPdf.attachmentId, "o", true)).toThrow(/缩略图/);
  s.attach([aPdf.attachmentId, aPptx.attachmentId], "o", "rt-doc-1");
  expect(s.images([aPdf.attachmentId, aPptx.attachmentId], "rt-doc-1")).toEqual([]);

  // Materialize read-only files with safe names and original extensions outside any git workspace.
  const materialized = s.materializeSessionFiles([aPdf.attachmentId, aPptx.attachmentId], "rt-doc-1");
  expect(materialized).toHaveLength(2);
  expect(materialized[0]!.path.endsWith(".pdf")).toBe(true);
  expect(materialized[1]!.path.endsWith(".pptx")).toBe(true);
  expect(materialized[1]!.path).not.toContain("..");
  expect(readFileSync(materialized[0]!.path)).toEqual(pdf);
  expect(readFileSync(materialized[1]!.path)).toEqual(pptx);
  expect(statSync(materialized[0]!.path).ino).toBe(statSync(join(s.root, "attachments", `${aPdf.attachmentId}.bin`)).ino);

  // Deduplication and owner-scoped hash reuse for files.
  const pdfDup = await s.upload(pdf, "application/pdf", "方案副本.pdf", "other", "d2");
  expect(statSync(join(s.root, "attachments", `${pdfDup.attachmentId}.bin`)).ino).toBe(statSync(join(s.root, "attachments", `${aPdf.attachmentId}.bin`)).ino);
  const reused = s.reuse(aPdf.sha256, "o", "d3", "重命名.pdf")!;
  expect(reused).toMatchObject({ kind: "file", originalName: "重命名.pdf", sha256: aPdf.sha256 });
  expect(s.reuse(aPdf.sha256, "intruder", "d3")).toBeUndefined();

  // Session image index must exclude file attachments.
  const idx = sessionImageIndex([{
    key: "user:1", seq: 1, kind: "message", role: "user", text: "看附件",
    attachments: [aPdf, aPptx], source: "platform", parserVersion: "1", availability: "recorded", recordedAt: new Date().toISOString()
  }]);
  expect(idx.items).toEqual([]);

  // Removing session cleans up materialized directory too.
  const dir = materialized[0]!.dir;
  expect(existsSync(dir)).toBe(true);
  s.removeSession("rt-doc-1");
  expect(existsSync(dir)).toBe(false);
});

it("rejects spoofed, unsupported, or oversized file attachments and enforces 30 MiB single / 50 MiB total limits", async () => {
  const s = store();
  await expect(s.upload(Buffer.from("not a pdf"), "application/pdf", "fake.pdf", "o", "d")).rejects.toThrow(/PDF/);
  await expect(s.upload(Buffer.from("not a zip"), "application/vnd.openxmlformats-officedocument.presentationml.presentation", "fake.pptx", "o", "d")).rejects.toThrow(/PPTX/);
  await expect(s.upload(Buffer.from([0x61, 0x00, 0x62]), "text/plain", "bin.txt", "o", "d")).rejects.toThrow(/TXT/);
  await expect(s.upload(Buffer.from("MZexe"), "application/x-msdownload", "bad.exe", "o", "d")).rejects.toThrow(/不支持/);
  await expect(s.upload(Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(FILE_LIMITS.singleBytes)]), "application/pdf", "huge.pdf", "o", "d")).rejects.toThrow(/30 MiB/);

  // 26 MiB + 26 MiB = 52 MiB > 50 MiB total limit
  const bigPdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(26 * 1024 ** 2, 0x20)]);
  const bigPdf2 = Buffer.concat([Buffer.from("%PDF-1.7\n%2\n"), Buffer.alloc(26 * 1024 ** 2, 0x20)]);
  const f1 = await s.upload(bigPdf, "application/pdf", "part1.pdf", "o", "d");
  const f2 = await s.upload(bigPdf2, "application/pdf", "part2.pdf", "o", "d");
  expect(s.resolve([f1.attachmentId], "o")).toHaveLength(1);
  expect(() => s.resolve([f1.attachmentId, f2.attachmentId], "o")).toThrow(/50 MiB/);
});
