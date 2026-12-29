"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文与北京时间。
var _t = window._t || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
var _tzone = () => (window.i18n ? window.i18n.timeZone() : "Asia/Shanghai");
var _tlang = () => (window.i18n ? window.i18n.intl() : "zh-CN");
const RT_IMAGE_DIAG_STORAGE = "pi-runtime-image-diagnostics-v1";
let rtImageDiagQueue = [];
try { rtImageDiagQueue = JSON.parse(localStorage.getItem(RT_IMAGE_DIAG_STORAGE) || "[]"); if (!Array.isArray(rtImageDiagQueue)) rtImageDiagQueue = []; } catch {}
rtImageDiagQueue = rtImageDiagQueue.filter(e => e && Date.now() - Date.parse(e.clientAt) < 24 * 3600000).slice(-40);
let rtImageDiagSending = false, rtImageDiagTimer;
function rtImageDiagSave() { try { localStorage.setItem(RT_IMAGE_DIAG_STORAGE, JSON.stringify(rtImageDiagQueue)); } catch {} }
function rtImageDiag(stage, fields = {}) {
  rtImageDiagQueue.push({ stage, clientAt: new Date().toISOString(), online: navigator.onLine, ...fields });
  rtImageDiagQueue = rtImageDiagQueue.slice(-40); rtImageDiagSave();
  clearTimeout(rtImageDiagTimer); rtImageDiagTimer = setTimeout(() => void rtImageDiagFlush(), 250);
}
async function rtImageDiagFlush() {
  if (rtImageDiagSending || !rtImageDiagQueue.length || navigator.onLine === false) return;
  rtImageDiagSending = true;
  const batch = rtImageDiagQueue.slice(0, 20);
  try {
    const r = await fetch("/api/runtime-attachment-diagnostics", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ events: batch }), signal: AbortSignal.timeout(8000) });
    if (r.ok) { rtImageDiagQueue = rtImageDiagQueue.filter(e => !batch.includes(e)); rtImageDiagSave(); }
  } catch {} finally {
    rtImageDiagSending = false;
    if (rtImageDiagQueue.length) { clearTimeout(rtImageDiagTimer); rtImageDiagTimer = setTimeout(() => void rtImageDiagFlush(), 10000); }
  }
}
window.addEventListener("online", () => void rtImageDiagFlush());
window.addEventListener("focus", () => void rtImageDiagFlush());
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void rtImageDiagFlush(); });
setTimeout(() => void rtImageDiagFlush(), 1000);
/* V3.4: drafts contain metadata only; image bytes remain on the authenticated host. */
const RT_IMAGE_STORAGE = "pi-agent-image-drafts-v1";
const rtImageFiles = new Map(), rtImageIntakes = new Map();
function rtForgetImage(localId) {
  rtImageIntakes.get(localId)?.cancel?.(); rtImageIntakes.delete(localId); rtImageFiles.delete(localId);
}
let rtImageDrafts = {};
try { rtImageDrafts = JSON.parse(localStorage.getItem(RT_IMAGE_STORAGE) || "{}"); } catch { /* private mode */ }
// Older versions persisted source references even when the corresponding message was omitted.
for (const d of Object.values(rtImageDrafts)) {
  if (d && !d.text && !d.images?.length && !d.pending) { delete d.noteRef; delete d.recommendationRef; delete d.elementRemodel; }
}
function rtStoredImageDrafts() {
  return Object.fromEntries(Object.entries(rtImageDrafts).map(([k, v]) => {
    const stored = { ...v };
    delete stored.pageRef;
    if (!v.images.length && !v.pending) { stored.text = ""; delete stored.noteRef; delete stored.recommendationRef; delete stored.elementRemodel; }
    return [k, stored];
  }));
}
function rtImageDraft(key) {
  if (!rtImageDrafts[key] || !Array.isArray(rtImageDrafts[key].images)) rtImageDrafts[key] = { draftId: Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join(""), text: "", images: [] };
  return rtImageDrafts[key];
}
function rtSaveImageDraft(key, text) {
  const d = rtImageDraft(key); if (text !== undefined) d.text = text;
  if (!d.text.trim() && !d.images.length && !d.pending) { delete d.noteRef; delete d.recommendationRef; delete d.elementRemodel; delete d.workspaceTask; }
  try { localStorage.setItem(RT_IMAGE_STORAGE, JSON.stringify(rtStoredImageDrafts())); } catch { /* in-memory fallback */ }
  // 会话列表里的「草稿」标签跟着输入 / 发图 / 移除图片即时变化
  if (typeof rtSyncDraftBadge === "function") rtSyncDraftBadge(key);
}
function rtClearImageDraft(key) { for (const i of rtImageDraft(key).images) rtForgetImage(i.localId); delete rtImageDrafts[key]; try { localStorage.setItem(RT_IMAGE_STORAGE, JSON.stringify(rtStoredImageDrafts())); } catch {} if (typeof rtSyncDraftBadge === "function") rtSyncDraftBadge(key); }
const RT_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"];
const RT_IMAGE_SINGLE_BYTES = 10 * 1024 ** 2;
const RT_IMAGE_TOTAL_BYTES = 20 * 1024 ** 2;
const RT_FILE_SINGLE_BYTES = 30 * 1024 ** 2;
const RT_FILE_TOTAL_BYTES = 50 * 1024 ** 2;
const RT_ATTACHMENT_MAX_COUNT = 5;
const RT_ATTACHMENT_ID_RE = /^(?:img|file)-[a-f0-9]{32}$/;
const RT_FILE_SPECS = [
  { ext: ".pdf", mime: "application/pdf", label: "PDF", inlinePreview: true },
  { ext: ".ppt", mime: "application/vnd.ms-powerpoint", label: "PPT" },
  { ext: ".pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", label: "PPTX" },
  { ext: ".doc", mime: "application/msword", label: "DOC" },
  { ext: ".docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "DOCX" },
  { ext: ".xls", mime: "application/vnd.ms-excel", label: "XLS" },
  { ext: ".xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", label: "XLSX" },
  { ext: ".txt", mime: "text/plain", label: "TXT", inlinePreview: true },
  { ext: ".md", mime: "text/markdown", label: "MD", inlinePreview: true },
  { ext: ".csv", mime: "text/csv", label: "CSV", inlinePreview: true },
  { ext: ".json", mime: "application/json", label: "JSON", inlinePreview: true }
];
const RT_FILE_ACCEPT = [...RT_FILE_SPECS.map(s => s.mime), ...RT_FILE_SPECS.map(s => s.ext)].join(",");

function rtFileExt(name) {
  const m = /(\.[a-zA-Z0-9]{1,12})$/.exec(String(name || "").trim());
  return m ? m[1].toLowerCase() : "";
}
function rtMatchFileSpec(mime, name) {
  const cleanMime = String(mime || "").split(";")[0].trim().toLowerCase();
  const ext = rtFileExt(name);
  const byExt = ext ? RT_FILE_SPECS.find(s => s.ext === ext) : null;
  const byMime = cleanMime && cleanMime !== "application/octet-stream" ? RT_FILE_SPECS.find(s => s.mime === cleanMime) : null;
  if (byExt && byMime) return byExt;
  if (byExt && (!cleanMime || cleanMime === "application/octet-stream" || cleanMime === "text/plain")) return byExt;
  return byMime || null;
}
function rtClassifyAttachmentFile(file) {
  const cleanMime = String(file?.type || "").split(";")[0].trim().toLowerCase();
  if (RT_IMAGE_MIMES.includes(cleanMime)) return { kind: "image", mime: cleanMime };
  const spec = rtMatchFileSpec(cleanMime, file?.name || "");
  if (spec) return { kind: "file", mime: spec.mime, label: spec.label, spec };
  return null;
}
function rtIsFileAttachment(item) {
  if (!item) return false;
  if (item.kind === "file") return true;
  if (String(item.attachmentId || "").startsWith("file-")) return true;
  const cleanMime = String(item.mimeType || "").split(";")[0].trim().toLowerCase();
  return !!(cleanMime && !RT_IMAGE_MIMES.includes(cleanMime));
}
function rtFileLabel(item) {
  const spec = rtMatchFileSpec(item?.mimeType, item?.originalName);
  if (spec) return spec.label;
  const ext = rtFileExt(item?.originalName).slice(1).toUpperCase();
  return ext || _t("文件");
}
function rtFormatAttachmentSize(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.ceil(n / 1024))} KB`;
}
function rtImageIds(key) { return rtImageDraft(key).images.filter(i => i.state === "ready").map(i => i.attachmentId); }
function rtImageSupport(kind, model) {
  const p = (ui.rt.profiles || []).find(p => p.runtimeKind === kind), m = p && ((p.models || []).find(m => m.id === model) || (!model && ((p.models || []).find(m => m.isDefault) || p.models?.[0])));
  return p?.capabilities?.imageInput?.status === "supported" && m?.inputModalities?.includes("image");
}
function rtImageError(key, kind, model) {
  const items = rtImageDraft(key).images;
  const hasFiles = items.some(rtIsFileAttachment);
  const onlyImages = items.filter(i => !rtIsFileAttachment(i));
  if (items.some(i => i.state === "uploading")) return hasFiles ? _t("附件正在上传，请稍候") : _t("图片正在上传，请稍候");
  if (items.some(i => i.state !== "ready")) return hasFiles ? _t("有附件上传失败或已过期，请重试或移除") : _t("有图片上传失败或已过期，请重试或移除");
  const totalBytes = items.reduce((n, i) => n + (i.byteSize || 0), 0);
  const totalLimit = hasFiles ? RT_FILE_TOTAL_BYTES : RT_IMAGE_TOTAL_BYTES;
  if (totalBytes > totalLimit) return hasFiles ? _t("附件总大小不能超过 50 MiB，请移除部分附件") : _t("图片总大小不能超过 20 MiB，请移除部分图片");
  if (onlyImages.length && !rtImageSupport(kind, model)) return _t("所选运行时或模型未确认支持图片输入，请更换模型或移除图片");
  if (kind === "claude-code") for (const i of onlyImages) {
    if (i.width > 8000 || i.height > 8000) return _t("{originalName}：Claude 图片单边不能超过 8000 像素", { originalName: i.originalName });
    if (4 * Math.ceil(i.byteSize / 3) > 10_000_000) return _t("{originalName}：Claude 图片 base64 编码后不能超过 10 MB，请使用较小图片", { originalName: i.originalName });
  }
  return "";
}
function rtRefreshImages(key) {
  const dialog = typeof document !== "undefined" ? document.querySelector?.("dialog.rt-session-orb[open]") : null;
  if (dialog) dialog.refreshOrb();
  // 新建草稿的上传可能早于浮层打开或晚于浮层收起，不能重绘来源页面。
  else if (key === "new" && ui.view !== "rt-new") return;
  else if (ui.view === "rt") rtRenderSoft();
  else renderMain();
}
/* Phone uplinks through the public proxies are slow, so shrink before sending: a long side the
   vision models never read only costs uplink, and vendor JPEG layouts (vivo trailers) can fail
   strict server decoding although the phone renders them. The browser decodes leniently, so
   re-encode large files up front and any JPEG/PNG the server cannot decode. Encode to the largest
   quality that fits a byte budget, preferring WebP (25%~35% smaller than JPEG at equal quality). */
const RT_IMAGE_MAX_SIDE = 1600, RT_IMAGE_TARGET_BYTES = 640 * 1024;
const RT_IMAGE_QUALITY_MIN = 0.5, RT_IMAGE_QUALITY_MAX = 0.86;
function rtCanvasBlob(bitmap, width, height, type, quality) {
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  const g = canvas.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, width, height); g.drawImage(bitmap, 0, 0, width, height);
  return new Promise(res => canvas.toBlob(res, type, quality));
}
/** 预算内取最高质量；预算外退到质量下限，取能做到的最小体积。 */
async function rtEncodeImage(bitmap, width, height) {
  const probe = await rtCanvasBlob(bitmap, width, height, "image/webp", RT_IMAGE_QUALITY_MAX);
  const type = probe && probe.type === "image/webp" ? "image/webp" : "image/jpeg";
  let best = type === "image/webp" ? probe : await rtCanvasBlob(bitmap, width, height, type, RT_IMAGE_QUALITY_MAX);
  if (best && best.size <= RT_IMAGE_TARGET_BYTES) return { blob: best, type };
  let lo = RT_IMAGE_QUALITY_MIN, hi = RT_IMAGE_QUALITY_MAX, fitting = null;
  for (let i = 0; i < 5 && hi - lo > 0.04; i++) {
    const q = (lo + hi) / 2, mid = await rtCanvasBlob(bitmap, width, height, type, q);
    if (!mid) break;
    if (mid.size <= RT_IMAGE_TARGET_BYTES) { fitting = mid; lo = q; } else hi = q;
  }
  if (fitting) return { blob: fitting, type };
  const floor = await rtCanvasBlob(bitmap, width, height, type, RT_IMAGE_QUALITY_MIN);
  if (floor && best && floor.size < best.size) best = floor;
  return best ? { blob: best, type } : null;
}
async function rtReencodeImage(file) {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, RT_IMAGE_MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale)), hgt = Math.max(1, Math.round(bmp.height * scale));
    const encoded = await rtEncodeImage(bmp, w, hgt);
    if (!encoded) return null;
    const name = (file.name || _t("图片")).replace(/\.[a-zA-Z0-9]{1,12}$/, "") + (encoded.type === "image/webp" ? ".webp" : ".jpg");
    return { blob: encoded.blob, name, width: w, height: hgt };
  } catch { return null; } finally { bmp?.close?.(); }
}
/** 优先 XHR（可上报传输字节进度）；无 XHR 的环境（诊断 vm）回退到 fetch。 */
function rtImagePost(url, headers, body, onProgress, signal) {
  if (signal?.aborted) return Promise.reject(new Error(_t("图片导入已取消")));
  if (typeof XMLHttpRequest !== "function") {
    return fetch(url, { method: "POST", headers, body, credentials: "same-origin", ...(signal ? { signal } : {}) }).then(async r => {
      let meta; try { meta = await r.json(); } catch { throw new Error(_t("上传响应无法解析（HTTP {status}），请重试", { status: r.status })); }
      return { ok: r.ok, status: r.status, meta };
    });
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    xhr.withCredentials = true;
    for (const [k, v] of Object.entries(headers)) if (v) xhr.setRequestHeader(k, v);
    xhr.timeout = 180000;
    xhr.upload.onprogress = ev => { if (ev.lengthComputable && ev.total) onProgress?.(ev.loaded / ev.total); };
    xhr.onload = () => {
      let meta; try { meta = JSON.parse(xhr.responseText || "{}"); } catch { return reject(new Error(_t("上传响应无法解析（HTTP {status}），请重试", { status: xhr.status }))); }
      resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, meta });
    };
    xhr.onerror = xhr.ontimeout = xhr.onabort = () => reject(new TypeError("network"));
    const abort = () => xhr.abort();
    signal?.addEventListener("abort", abort, { once: true });
    xhr.onloadend = () => signal?.removeEventListener("abort", abort);
    xhr.send(body);
  });
}
/** 纯 JS SHA-256：局域网 http 打开时没有 crypto.subtle（只在安全上下文提供），用它兜底。 */
function rtSha256(bytes) {
  const K = new Uint32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
  const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const n = bytes.length, total = Math.ceil((n + 9) / 64) * 64, buf = new Uint8Array(total);
  buf.set(bytes); buf[n] = 0x80;
  const view = new DataView(buf.buffer); view.setUint32(total - 8, Math.floor(n / 0x20000000)); view.setUint32(total - 4, (n * 8) >>> 0);
  const W = new Uint32Array(64), rotr = (x, k) => (x >>> k) | (x << (32 - k));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) { const a = W[i - 15], b = W[i - 2]; W[i] = W[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + W[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10)); }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  return Array.from(H, x => x.toString(16).padStart(8, "0")).join("");
}
/** 原文件（压缩前）的 SHA-256：同一张图再次添加时用它向服务端要已存的副本。读不到文件返回 ""。 */
async function rtImageSourceHash(file) {
  try {
    if (typeof file.arrayBuffer !== "function") return "";
    const data = await file.arrayBuffer();
    if (globalThis.crypto?.subtle) return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), b => b.toString(16).padStart(2, "0")).join("");
    return rtSha256(new Uint8Array(data));
  } catch { return ""; }
}
/** 命中返回附件元数据（不传字节）；未命中、出错、超时一律返回 null，交给正常上传。 */
async function rtImageReuse(key, sha256, uploadId, name) {
  if (!sha256) return null;
  try {
    const r = await fetch("/api/runtime-attachments/reuse", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ sha256, draftId: rtImageDraft(key).draftId, ...(name ? { name } : {}) }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) return null;
    const meta = await r.json();
    if (meta?.reused !== true || !RT_ATTACHMENT_ID_RE.test(meta.attachmentId || "")) return null;
    rtImageDiag("reused", { uploadId, bytes: meta.byteSize });
    return meta;
  } catch { return null; }
}
let rtImageRefreshTimer;
function rtRefreshImagesSoon(key) { if (rtImageRefreshTimer) return; rtImageRefreshTimer = setTimeout(() => { rtImageRefreshTimer = undefined; rtRefreshImages(key); }, 120); }
const rtSleep = ms => new Promise(res => setTimeout(res, ms));
async function rtUploadImage(key, item, file, { isCurrent = () => true, signal } = rtImageIntakes.get(item.localId) || {}) {
  if (!isCurrent()) return;
  const classified = rtClassifyAttachmentFile(file);
  const isFile = item.kind === "file" || classified?.kind === "file";
  item.state = "uploading"; item.error = ""; item.progress = 0; item.phase = isFile ? "upload" : "encoding";
  if (isFile) { item.kind = "file"; if (classified?.mime) item.mimeType = classified.mime; }
  rtSaveImageDraft(key); rtRefreshImages(key);
  const uploadId = item.uploadId || ("upload-" + (globalThis.crypto?.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("")));
  item.uploadId = uploadId;
  const started = Date.now(); let phase = "request", status, currentId = uploadId;
  const reencode = async (why) => {
    const re = await rtReencodeImage(file);
    if (!re) { rtImageDiag("reencode_failed", { uploadId, reason: why, mime: file.type, bytes: file.size }); return null; }
    rtImageDiag("reencoded", { uploadId, reason: why, originalBytes: file.size, bytes: re.blob.size, width: re.width, height: re.height });
    return re;
  };
  let sourceHash = "";
  const post = async (body, name, id, explicitMime) => {
    currentId = id;
    const url = `/api/runtime-attachments?draftId=${encodeURIComponent(rtImageDraft(key).draftId)}&name=${encodeURIComponent(name)}`;
    const contentType = explicitMime || body.type || "application/octet-stream";
    const headers = { "content-type": contentType, "x-upload-id": id, ...(sourceHash ? { "x-source-sha256": sourceHash } : {}) };
    for (let attempt = 0; ; attempt++) {
      if (!isCurrent()) throw new Error(_t("附件导入已取消"));
      phase = "request"; status = undefined;
      rtImageDiag("request_started", { uploadId: id, mime: contentType, bytes: body.size, attempt });
      try {
        const result = await rtImagePost(url, headers, body, p => { if (isCurrent()) { item.progress = p; rtRefreshImagesSoon(key); } }, signal);
        status = result.status; phase = "response_parse";
        rtImageDiag("response_received", { uploadId: id, status, durationMs: Date.now() - started });
        phase = "server_result";
        // 服务端并发占满时返回 503 且不排队；退避重试，避免用户看到一次假失败。
        if (result.status === 503 && attempt < 2) { phase = "retry"; await rtSleep(500 * (attempt + 1)); continue; }
        return result;
      } catch (e) {
        if (!(e instanceof TypeError) || attempt >= 2) throw e;
        phase = "retry"; rtImageDiag("retry", { uploadId: id, errorName: e.name, attempt }); await rtSleep(500 * (attempt + 1));
      }
    }
  };
  try {
    let reencoded = false;
    let body = file, name = file.name || (isFile ? _t("文件") : _t("图片"));
    // 图片统一转成 WebP；文档文件原样上传不压缩。
    // 同时查「这份附件传过没有」：命中就直接用；没命中时图片压缩已在进行，不多等。
    const encoding = !isFile && file.type !== "image/webp" ? reencode("format") : Promise.resolve(null);
    sourceHash = await rtImageSourceHash(file);
    if (!isCurrent()) return;
    const hit = await rtImageReuse(key, sourceHash, uploadId, isFile ? name : undefined);
    if (!isCurrent()) return;
    if (hit) {
      Object.assign(item, hit, { state: "ready", phase: undefined, progress: undefined }); delete item.reused; rtImageFiles.delete(item.localId);
      rtImageDiag("ready", { uploadId, durationMs: Date.now() - started });
      rtSaveImageDraft(key); rtRefreshImages(key); return;
    }
    const re = await encoding;
    if (!isCurrent()) return;
    if (re) { body = re.blob; name = re.name; reencoded = true; }
    item.phase = "upload"; rtRefreshImagesSoon(key);
    const explicitMime = isFile ? (classified?.mime || item.mimeType || body.type || "application/octet-stream") : undefined;
    let { ok, status: code, meta } = await post(body, name, reencoded ? uploadId + "-re" : uploadId, explicitMime);
    if (!isFile && !ok && code === 400 && !reencoded && /损坏|解码|不完整/.test(meta.error || "")) {
      const re = await reencode("decode");
      if (re) ({ ok, status: code, meta } = await post(re.blob, re.name, uploadId + "-re"));
      // The phone's own browser cannot decode the bytes either: the picker handed over an
      // incomplete copy (e.g. a stale gallery size record), even if the gallery shows it fine.
      else throw new Error(_t("手机交给浏览器的图片数据不完整（相册里能看但浏览器读不全）。请在相册里编辑后另存一份、截图，或从「文件」里选原图再上传"));
    }
    if (!isCurrent()) return;
    if (!ok) throw new Error(meta.error || _t("上传失败（{code}）", { code }));
    Object.assign(item, meta, { state: "ready", phase: undefined, progress: undefined }); rtImageFiles.delete(item.localId);
    rtImageDiag("ready", { uploadId: currentId, durationMs: Date.now() - started });
  } catch (e) { if (!isCurrent()) return; item.state = "failed"; item.phase = undefined; item.error = e.name === "TypeError" && (phase === "request" || phase === "retry") ? _t("网络中断或上传超时，请重试") : e.message; rtImageDiag("failed", { uploadId: currentId, phase, status, errorName: e.name, durationMs: Date.now() - started }); }
  rtSaveImageDraft(key); rtRefreshImages(key);
}
/** 手机上行是瓶颈，但串行上传让多图总时长成倍增长；服务端为 2 个并发预留，这里对齐。 */
async function rtRunLimited(items, limit, run) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const item = items[next++]; await run(item); }
  }));
}
async function rtAddImages(key, files, intake = {}) {
  const d = rtImageDraft(key), queue = [];
  for (const file of files) {
    if (d.images.length >= RT_ATTACHMENT_MAX_COUNT) { announce(_t("每条消息最多 5 个附件")); break; }
    const classified = rtClassifyAttachmentFile(file);
    const isFile = classified?.kind === "file";
    const i = {
      ...(intake.intakeId ? { intakeId: intake.intakeId } : {}),
      localId: Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join(""),
      originalName: file.name || (isFile ? _t("文档") : _t("粘贴图片")),
      byteSize: file.size,
      ...(isFile ? { kind: "file", mimeType: classified.mime } : {}),
      state: "uploading"
    };
    d.images.push(i); rtImageFiles.set(i.localId, file);
    if (intake.intakeId) rtImageIntakes.set(i.localId, intake);
    i.uploadId = "upload-" + i.localId;
    const fields = { uploadId: i.uploadId, mime: classified?.mime || file.type, bytes: file.size, extension: /\.([a-zA-Z0-9]{1,12})$/.exec(file.name || "")?.[1] || "" };
    rtImageDiag("selected", fields);
    if (!classified) {
      i.state = "failed";
      i.error = String(file.type || "").startsWith("image/") ? _t("仅支持 PNG、JPEG、静态 WebP，单图最大 10 MiB") : _t("不支持的文件格式（支持图片及 PDF/PPT/Word/Excel/TXT/MD/CSV/JSON）");
      rtImageDiag("client_rejected", { ...fields, reason: "format" });
      rtSaveImageDraft(key); rtRefreshImages(key); continue;
    }
    const maxBytes = isFile ? RT_FILE_SINGLE_BYTES : RT_IMAGE_SINGLE_BYTES;
    if (!file.size || file.size > maxBytes) {
      i.state = "failed";
      i.error = !file.size ? _t("文件内容为空") : isFile ? _t("单个文件不能超过 30 MiB") : _t("仅支持 PNG、JPEG、静态 WebP，单图最大 10 MiB");
      rtImageDiag("client_rejected", { ...fields, reason: "size" });
      rtSaveImageDraft(key); rtRefreshImages(key); continue;
    }
    queue.push({ i, file });
  }
  await rtRunLimited(queue, 2, ({ i, file }) => rtUploadImage(key, i, file, intake));
}
const rtAddAttachments = rtAddImages;
/** Remove only quick-import screenshots when their authorization is invalidated. */
function rtRemoveIntakeImages(key) {
  const draft = rtImageDrafts[key];
  if (!draft) return;
  for (const image of draft.images) if (image.intakeId) rtForgetImage(image.localId);
  draft.images = draft.images.filter(image => !image.intakeId);
  rtSaveImageDraft(key);
  if (key === 'new' || ui.view === 'rt-new' || ui.view === 'rt') rtRefreshImages(key);
}
/** 待办图片本来就在服务端：直接按 id 建附件，手机既不下载也不上传。
 *  返回没能这样附上的图片，由调用方退回「下载再上传」。 */
async function rtAddNoteImages(key, images) {
  const d = rtImageDraft(key), jobs = [], rest = [];
  for (const image of images || []) {
    if (!image?.id) continue;
    if (d.images.length >= RT_ATTACHMENT_MAX_COUNT) { announce(_t("每条消息最多 5 张图片")); break; }
    const i = { localId: Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join(""), originalName: image.name || _t("图片"), byteSize: image.byteSize || 0, state: "uploading", phase: "upload" };
    i.uploadId = "upload-" + i.localId;
    d.images.push(i); rtImageFiles.set(i.localId, { noteImage: image.id });
    jobs.push({ i, image });
  }
  rtSaveImageDraft(key); rtRefreshImages(key);
  await rtRunLimited(jobs, 2, async ({ i, image }) => {
    const started = Date.now();
    try {
      const r = await fetch("/api/runtime-attachments/from-note", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ noteImageId: image.id, draftId: d.draftId }) });
      const meta = await r.json().catch(() => ({}));
      if (!r.ok || !/^img-[a-f0-9]{32}$/.test(meta.attachmentId || "")) throw new Error(meta.error || `HTTP ${r.status}`);
      Object.assign(i, meta, { state: "ready", phase: undefined, progress: undefined });
      rtImageDiag("from_note", { uploadId: i.uploadId, bytes: meta.byteSize, durationMs: Date.now() - started });
    } catch (e) {
      d.images = d.images.filter(x => x !== i); rest.push(image);
      rtImageDiag("from_note_failed", { uploadId: i.uploadId, errorName: e?.name, durationMs: Date.now() - started });
    } finally { rtImageFiles.delete(i.localId); }
  });
  rtSaveImageDraft(key); rtRefreshImages(key);
  return rest;
}
function rtImagePaste(key, ev) {
  const files = Array.from(ev.clipboardData?.files || []); if (!files.length) return;
  ev.preventDefault(); const text = ev.clipboardData.getData("text/plain");
  if (text) { ev.target.setRangeText(text, ev.target.selectionStart, ev.target.selectionEnd, "end"); ev.target.dispatchEvent(new Event("input", { bubbles: true })); }
  void rtAddImages(key, files);
}
function rtImageDrop(key, ev) { if (ev.dataTransfer?.files.length) { ev.preventDefault(); void rtAddImages(key, Array.from(ev.dataTransfer.files)); } }
function rtAttachmentUrl(i, session, thumbnail = false, download = false) {
  const params = [];
  if (session) params.push(`session=${encodeURIComponent(session)}`);
  if (thumbnail) params.push("thumbnail=1");
  if (download) params.push("download=1");
  return `/api/runtime-attachments/${encodeURIComponent(i.attachmentId)}${params.length ? "?" + params.join("&") : ""}`;
}
function rtOfficeAttachment(i) {
  return /\.(doc|xls|ppt)x?$/i.test(i.originalName||"") && typeof openUnifiedPreview === "function";
}
function rtOpenFileAttachment(i, session, trigger) {
  if(rtOfficeAttachment(i)){
    const address = rtAttachmentUrl(i, session);
    const url = address + (address.includes("?") ? "&" : "?") + "office=1";
    return openUnifiedPreview({name:i.originalName,copyMode:"none",sourceKind:"attachment",
      load:async()=>({mode:"office"}),mediaUrlFor:()=>({url})},trigger||document.activeElement);
  }
  const spec = rtMatchFileSpec(i?.mimeType, i?.originalName);
  const url = rtAttachmentUrl(i, session, false, !spec?.inlinePreview);
  if (spec?.inlinePreview) {
    window.open(url, "_blank", "noopener");
    return;
  }
  const a = document.createElement("a");
  a.href = url; a.download = i.originalName || "file"; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
}
/** 放大查看：先看压缩图（size=view），栏上「原图」切回原始文件 */
function rtAttachmentZoomItem(i, session) { const url = rtAttachmentUrl(i, session); return { src: `${url}${url.includes("?") ? "&" : "?"}size=view`, original: url, name: i.originalName, kind: "attachment", attachmentId: i.attachmentId }; }
function rtPreviewAttachment(i, session) {
  if (rtIsFileAttachment(i)) { rtOpenFileAttachment(i, session); return; }
  const url = rtAttachmentUrl(i, session);
  if (typeof openImageZoom === "function") { openImageZoom([rtAttachmentZoomItem(i, session)], 0); return; }
  const dialog = h("dialog", { class: "rt-image-dialog", "aria-label": i.originalName, onclick: ev => { if (ev.target === dialog) dialog.close(); }, onclose: () => dialog.remove() },
    h("button", { type: "button", class: "btn", onclick: () => dialog.close(), "aria-label": _t("关闭图片预览") }, _t("关闭")),
    h("p", {}, i.originalName), h("img", { src: url, alt: i.originalName }));
  document.body.append(dialog); dialog.showModal();
}
/** 多张附件：只把图片交给缩放查看器左右切换；文档附件单独打开/下载 */
function rtPreviewAttachments(images, index, session, trigger) {
  const list = (images || []).filter(i => i && !rtIsFileAttachment(i));
  if (!list.length) return;
  const at = Math.min(Math.max(0, index | 0), list.length - 1);
  if (session && typeof rtOpenSessionImages === "function" && rtOpenSessionImages(session, rtAttachmentZoomItem(list[at], session), trigger)) return;
  if (typeof openImageZoom === "function") { openImageZoom(list.map(i => rtAttachmentZoomItem(i, session)), at); return; }
  rtPreviewAttachment(list[at], session);
}
function rtAttachmentHistory(images, session) {
  if (!images?.length) return null;
  const onlyImages = images.filter(i => i && !rtIsFileAttachment(i));
  return h("div", { class: "rt-attachment-strip" }, images.map((i) => {
    if (rtIsFileAttachment(i)) {
      const label = rtFileLabel(i);
      const spec = rtMatchFileSpec(i.mimeType, i.originalName);
      const url = rtAttachmentUrl(i, session, false, !spec?.inlinePreview);
      return h("a", {
        class: "rt-attachment-card rt-attachment-file-card",
        href: url,
        ...(rtOfficeAttachment(i) ? {onclick:ev=>{
          if(ev.metaKey||ev.ctrlKey||ev.shiftKey||ev.altKey)return;
          ev.preventDefault();void rtOpenFileAttachment(i,session,ev.currentTarget);
        }} : {}),
        ...(spec?.inlinePreview ? { target: "_blank", rel: "noopener" } : { download: i.originalName || "file", rel: "noopener" }),
        "aria-label": _t("{v1}文件 {originalName}", { v1: rtOfficeAttachment(i) ? _t("预览") : spec?.inlinePreview ? _t("打开") : _t("下载"), originalName: i.originalName })
      },
        h("span", { class: "rt-file-badge" }, label),
        h("span", { class: "rt-attachment-name" }, i.originalName),
        h("span", { class: "small muted" }, rtFormatAttachmentSize(i.byteSize))
      );
    }
    const imgIndex = Math.max(0, onlyImages.indexOf(i));
    const card = h("button", { type: "button", class: "rt-attachment-card", onclick: ev => rtPreviewAttachments(onlyImages, imgIndex, session, ev.currentTarget), "aria-label": _t("查看图片 {originalName}", { originalName: i.originalName }) },
      h("img", { src: rtAttachmentUrl(i, session, true), alt: i.originalName, loading: "lazy", onerror: ev => { ev.target.hidden = true; ev.target.parentElement.append(h("span", {}, _t("图片缺失或无权读取"))); } }),
      h("span", { class: "rt-attachment-name" }, i.originalName));
    // 会话图片查看器打开时直接带上页面上的附件图
    return session && typeof rtGalleryMark === "function" ? rtGalleryMark(card, rtAttachmentZoomItem(i, session)) : card;
  }));
}
/**
 * 附件草稿区：缩略图/文件卡节点与「＋」按钮分开返回。
 * node 放在输入框上方；addButton 由调用方放到输入框底部的动作行里（和发送按钮同一行、靠左）。
 * 没有草稿附件时 node 带 empty 类，由 CSS 隐藏，避免占一行高度。
 */
function rtUploadLabel(i) { return i.phase === "encoding" ? _t("压缩中…") : i.progress > 0 && i.progress < 1 ? _t("上传中 {v1}%", { v1: Math.round(i.progress * 100) }) : _t("上传中…"); }
/**
 * 文件选择器常驻 body、不随输入区重绘：手机上输入区会被轮询 / 状态更新整块重绘，
 * 原先 input 放在会被重绘（或排队部署时根本不渲染）的节点里，点「＋」时 input.click() 落在已脱离页面的元素上，相册就拉不起来。
 * 这里在点击/松手手势里同步调用常驻 input 的 click()，目标 key 每次触发时再指定。
 */
let rtImagePickerInput = null, rtImagePickerKey = "";
function rtOpenImagePicker(key) {
  if (!rtImagePickerInput || !rtImagePickerInput.isConnected) {
    const input = document.createElement("input");
    input.type = "file"; input.accept = "image/png,image/jpeg,image/webp"; input.multiple = true; input.tabIndex = -1;
    input.setAttribute("aria-hidden", "true"); input.setAttribute("aria-label", _t("添加图片"));
    input.dataset.pickerKind = "image";
    // 不用 display:none / hidden：个别手机浏览器对它们不弹选择器
    input.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden";
    input.addEventListener("change", () => {
      const files = Array.from(input.files || []), target = rtImagePickerKey;
      rtImageDiag("picker_result", { count: files.length });
      input.value = "";
      if (target && files.length) void rtAddImages(target, files);
    });
    document.body.appendChild(input);
    rtImagePickerInput = input;
  }
  rtImagePickerKey = key;
  rtImagePickerInput.value = "";
  rtImagePickerInput.click();
}
let rtFilePickerInput = null, rtFilePickerKey = "";
function rtOpenFilePicker(key) {
  rtImageDiag("picker_opened", { reason: "file" });
  if (!rtFilePickerInput || !rtFilePickerInput.isConnected) {
    const input = document.createElement("input");
    input.type = "file"; input.accept = RT_FILE_ACCEPT; input.multiple = true; input.tabIndex = -1;
    input.setAttribute("aria-hidden", "true"); input.setAttribute("aria-label", _t("上传文件"));
    input.dataset.pickerKind = "file";
    input.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden";
    input.addEventListener("change", () => {
      const files = Array.from(input.files || []), target = rtFilePickerKey;
      rtImageDiag("picker_result", { count: files.length, reason: "file" });
      input.value = "";
      if (target && files.length) void rtAddImages(target, files);
    });
    document.body.appendChild(input);
    rtFilePickerInput = input;
  }
  rtFilePickerKey = key;
  rtFilePickerInput.value = "";
  rtFilePickerInput.click();
}
/**
 * 长按加号直接拍照：点按仍然打开相册 / 图片选择，按住不动换成带 capture 的输入，系统相机拍完就回到同一个上传流程。
 * 按住并向上滑动则取消拍照计时，松手直接打开系统文件选择界面（PDF / PPT 等文档），不经过中间弹层。
 * 输入常驻 body：输入区重复重绘时，长按或上滑松手点到的仍是页面里的那个 input。
 */
const RT_CAMERA_HOLD_MS = 480;
const RT_SWIPE_OPEN_PX = 18;
let rtCameraInput = null, rtCameraKey = "";
function rtCameraInputNode() {
  if (rtCameraInput && rtCameraInput.isConnected) return rtCameraInput;
  const input = document.createElement("input");
  input.type = "file"; input.accept = "image/png,image/jpeg,image/webp"; input.multiple = false;
  input.setAttribute("capture", "environment");
  input.dataset.pickerKind = "camera";
  input.tabIndex = -1; input.setAttribute("aria-hidden", "true"); input.setAttribute("aria-label", _t("拍照"));
  input.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden";
  input.addEventListener("change", () => {
    const files = Array.from(input.files || []), target = rtCameraKey;
    rtImageDiag("picker_result", { count: files.length, reason: "camera" });
    input.value = "";
    if (target && files.length) void rtAddImages(target, files);
  });
  document.body.appendChild(input);
  rtCameraInput = input;
  return input;
}
function rtOpenCamera(key) {
  rtImageDiag("picker_opened", { reason: "camera" });
  const input = rtCameraInputNode();
  rtCameraKey = key; input.value = "";
  input.click();
}
function rtAttachmentComposer(key, kind, model, disabled = false) {
  const d = rtImageDraft(key);
  for (const i of d.images) {
    if (i.state === "uploading" && !rtImageFiles.has(i.localId)) { i.state = "failed"; i.error = _t("上传未完成，请重新添加"); }
    if (!d.pending && i.expiresAt && Date.parse(i.expiresAt) < Date.now()) { i.state = "expired"; i.error = rtIsFileAttachment(i) ? _t("文件已过期，请重新添加") : _t("图片已过期，请重新添加"); }
  }
  // 点击处理不捕获 key：输入区重绘时会沿用旧节点（rtAdoptAttachmentTools），目标会话从节点上读
  // 长按/上滑状态挂在节点自己的闭包上：输入区重绘沿用旧节点时，点击、长按与上滑仍然指向同一份状态。
  const hold = { timer: 0, camera: false, suppressClick: false, mode: "idle", swipeReady: false, key, x: 0, y: 0, pointerId: -1 };
  const full = d.images.length >= RT_ATTACHMENT_MAX_COUNT;
  const addButton = h("button", { type: "button", class: "rt-attachment-add", "data-draft-key": key, disabled: disabled || full, title: full ? _t("最多 5 个附件") : _t("点按选图片，长按拍照，按住上滑选文件"), "aria-label": _t("添加图片"),
    onclick: ev => {
      if (hold.camera || hold.suppressClick) { hold.camera = false; hold.suppressClick = false; ev.preventDefault(); return; }
      rtImageDiag("picker_opened"); rtOpenImagePicker(ev.currentTarget.dataset.draftKey);
    } },
    h("span", { class: "rt-attachment-add-icon", "aria-hidden": "true" }, "＋"),
    h("span", { class: "rt-attachment-add-text" }, _t("图片")));
  rtHoldForCamera(addButton, hold);
  const readyImages = d.images.filter(x => x.state === "ready" && !rtIsFileAttachment(x));
  const node = h("div", { class: `rt-attachments${d.images.length ? "" : " empty"}` },
    h("div", { class: "rt-attachment-strip rt-attachment-draft-strip" }, d.images.map(i => {
      const isFile = rtIsFileAttachment(i);
      const label = isFile ? rtFileLabel(i) : "";
      return h("div", { class: `rt-attachment-card rt-attachment-draft-card${isFile ? " rt-attachment-file-card" : ""}` },
        isFile
          ? (i.state === "ready"
            ? h("button", { type: "button", class: "rt-file-thumb", onclick: () => rtOpenFileAttachment(i, null), "aria-label": _t("打开文件 {originalName}", { originalName: i.originalName }) }, h("span", { class: "rt-file-badge" }, label))
            : h("span", { class: "rt-file-badge" }, label))
          : (i.state === "ready"
            ? h("button", { type: "button", class: "rt-image-thumb", onclick: () => rtPreviewAttachments(readyImages, Math.max(0, readyImages.indexOf(i)), null), "aria-label": _t("预览图片 {originalName}", { originalName: i.originalName }) }, h("img", { src: rtAttachmentUrl(i, null, true), alt: i.originalName, onerror: () => { if (i.state === "ready") { i.state = "expired"; i.error = _t("图片已过期或无权读取，请重新添加"); rtSaveImageDraft(key); rtRefreshImages(key); } } }))
            : null),
        h("span", { class: "rt-attachment-name" }, i.originalName),
        h("span", { class: "small" }, i.state === "uploading" ? rtUploadLabel(i) : i.state === "ready" ? rtFormatAttachmentSize(i.byteSize) : i.error || _t("上传失败")),
        i.state === "failed" && rtImageFiles.has(i.localId) ? h("button", { type: "button", class: "btn small", disabled, onclick: () => void rtUploadImage(key, i, rtImageFiles.get(i.localId)) }, _t("重试上传")) : null,
        h("button", { type: "button", class: "btn small rt-attachment-remove", disabled, "aria-label": _t("移除{v1} {originalName}", { v1: isFile ? _t("文件") : _t("图片"), originalName: i.originalName }), onclick: () => { d.images = d.images.filter(x => x !== i); rtForgetImage(i.localId); ui.rt.sendKey = null; rtSaveImageDraft(key); rtRefreshImages(key); } }, _t("移除")));
    })),
    d.images.length ? h("p", { class: "small warn", role: "status" }, rtImageError(key, kind, model)) : null);
  return { node, addButton: h("span", { class: `rt-attachment-tools${rtClipboardSlotWanted() ? " has-slot" : ""}` }, addButton, rtClipboardShortcut(key, disabled)) };
}
/**
 * 加号的三段手势（无中间弹层）：
 * - 点按（早于 480ms 松手且未上滑）：选图片
 * - 按住不动满 480ms：直接打开系统相机拍照
 * - 按住并向上滑动：取消拍照计时，松手直接打开系统文件选择界面；滑回原位松手则取消
 * 键盘聚焦加号按 ArrowUp 同样直接打开系统文件选择界面。
 */
function rtHoldForCamera(button, hold) {
  // 按住期间可能关掉了浮层、切换了草稿，或刚好达到附件上限。
  const canOpen = () => button.isConnected && !button.disabled && !button.closest("[inert]") && button.dataset.draftKey === hold.key;
  const clearTimer = () => { if (hold.timer) { clearTimeout(hold.timer); hold.timer = 0; } };
  const detachWindow = () => {
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
  };
  const cancel = () => {
    clearTimer();
    detachWindow();
    hold.mode = "idle";
    hold.swipeReady = false;
    hold.pointerId = -1;
    button.classList.remove("rt-attachment-add-holding", "rt-attachment-add-swiping");
  };
  const onMove = ev => {
    if (hold.pointerId >= 0 && ev.pointerId !== hold.pointerId) return;
    const dx = ev.clientX - hold.x, dy = hold.y - ev.clientY;
    if (hold.mode === "holding") {
      if (dy >= RT_SWIPE_OPEN_PX && dy >= Math.abs(dx)) {
        clearTimer();
        hold.mode = "swipe";
        hold.swipeReady = true;
        button.classList.remove("rt-attachment-add-holding");
        button.classList.add("rt-attachment-add-swiping");
        if (typeof navigator.vibrate === "function") navigator.vibrate(10);
        return;
      }
      // 向上滑途中（尚未达到触发阈值）继续跟踪，不误取消；横向或向下移动超 12px 才取消长按
      if (Math.abs(dx) > 12 || dy < -12) cancel();
      return;
    }
    if (hold.mode === "swipe") {
      const ready = dy >= 12 && Math.abs(dx) <= Math.max(96, dy * 1.5);
      if (ready !== hold.swipeReady) {
        hold.swipeReady = ready;
        button.classList.toggle("rt-attachment-add-swiping", ready);
      }
    }
  };
  const onUp = ev => {
    if (hold.pointerId >= 0 && ev.pointerId !== hold.pointerId) return;
    if (hold.mode === "swipe") {
      const trigger = hold.swipeReady, key = hold.key;
      cancel();
      hold.suppressClick = true;
      setTimeout(() => { hold.suppressClick = false; }, 0);
      if (trigger && canOpen()) rtOpenFilePicker(key);
      return;
    }
    cancel();
  };
  const onCancel = ev => {
    if (hold.pointerId >= 0 && ev.pointerId !== hold.pointerId) return;
    cancel();
  };
  button.addEventListener("pointerdown", ev => {
    if (button.disabled || (ev.pointerType === "mouse" && ev.button !== 0)) return;
    hold.x = ev.clientX; hold.y = ev.clientY; hold.key = button.dataset.draftKey || hold.key;
    hold.camera = false; hold.suppressClick = false; hold.mode = "holding"; hold.swipeReady = false; hold.pointerId = ev.pointerId ?? -1;
    button.classList.add("rt-attachment-add-holding");
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    hold.timer = setTimeout(() => {
      if (!canOpen()) return cancel();
      hold.timer = 0; hold.camera = true; hold.mode = "idle";
      detachWindow();
      button.classList.remove("rt-attachment-add-holding");
      if (typeof navigator.vibrate === "function") navigator.vibrate(12);
      rtOpenCamera(hold.key);
    }, RT_CAMERA_HOLD_MS);
  });
  button.addEventListener("keydown", ev => {
    if (button.disabled) return;
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      hold.key = button.dataset.draftKey || hold.key;
      rtOpenFilePicker(hold.key);
    }
  });
  // 手机长按会弹系统选择 / 分享菜单，按住加号不该出现它
  button.addEventListener("contextmenu", ev => ev.preventDefault());
  button.addEventListener("blur", () => { if (hold.mode === "holding") cancel(); });
}

/**
 * 加号与剪贴板快捷按钮这一组（.rt-attachment-tools）在输入区重绘时沿用旧节点，只把新状态同步上去：
 * 进入会话时输入区会随缓存画面 → 最新详情 → 状态核对多次重绘，每次整块新建会让加号闪一下、丢失焦点。
 * 新旧两组结构不一致（子节点数量或标签不同）时不处理，仍用新建的节点。
 * 返回之前聚焦在这一组里的元素，调用方在换完节点后把焦点还回去。
 */
function rtAdoptAttachmentTools(oldRoot, newRoot) {
  const oldTools = oldRoot.querySelector(".rt-attachment-tools"), newTools = newRoot.querySelector(".rt-attachment-tools");
  const focused = oldTools?.contains(document.activeElement) ? document.activeElement : null;
  if (!rtSyncAttachmentTools(oldTools, newTools)) return null;
  newTools.replaceWith(oldTools);
  return focused;
}

// 浮层在原位更新，避免移动节点打断焦点和正在进行的加号手势。
function rtSyncAttachmentTools(oldTools, newTools) {
  if (!oldTools || !newTools || oldTools.children.length !== newTools.children.length) return false;
  const pairs = [[oldTools, newTools], ...[...newTools.children].map((n, i) => [oldTools.children[i], n])];
  if (pairs.some(([o, n]) => o.tagName !== n.tagName)) return false;
  for (const [o, n] of pairs) {
    for (const a of [...o.attributes]) if (!n.hasAttribute(a.name)) o.removeAttribute(a.name);
    for (const a of n.attributes) {
      if (a.name === "class" && (o.classList.contains("rt-attachment-add-holding") || o.classList.contains("rt-attachment-add-swiping"))) {
        const extra = [o.classList.contains("rt-attachment-add-holding") ? "rt-attachment-add-holding" : "", o.classList.contains("rt-attachment-add-swiping") ? "rt-attachment-add-swiping" : ""].filter(Boolean).join(" ");
        const nextClass = `${a.value} ${extra}`;
        if (o.getAttribute("class") !== nextClass) o.setAttribute("class", nextClass);
        continue;
      }
      if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
    }
    if (o !== oldTools && o.innerHTML !== n.innerHTML) o.replaceChildren(...n.childNodes);
  }
  return true;
}

let rtClipboardPreviewFile, rtClipboardPreviewUrl = '';
/** 原生缩略图生成失败时也给个图标，别留一个空圆点（内联 SVG，不额外发请求）。 */
const RT_CLIPBOARD_GLYPH = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8a85" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="14" rx="2.5"/><circle cx="12" cy="13" r="3.5"/><path d="M8 6l1.4-2h5.2L16 6"/></svg>');
// Update only these buttons when the clipboard changes: preserve focus, text and keyboard.
function rtClipboardShortcut(key, disabled = false) {
  const button = h("button", { type: "button", class: "rt-clipboard-shortcut", hidden: true, "aria-label": _t("上传剪贴板图片"), title: _t("上传剪贴板图片"), onclick: ev => void window.imageIntake?.importClipboard(ev.currentTarget.dataset.clipboardKey) });
  button.dataset.clipboardKey = key; button.dataset.clipboardDisabled = disabled ? '1' : '0';
  rtPaintClipboardShortcut(button);
  return button;
}
/** 气泡预览：相册图片只带一张缩略图（data URL），剪贴板仍是本地文件（blob 地址）。 */
function rtClipboardPreviewSource(item) {
  const source = item?.thumb || item?.file;
  if (rtClipboardPreviewFile !== source) {
    if (rtClipboardPreviewUrl.startsWith('blob:')) URL.revokeObjectURL(rtClipboardPreviewUrl);
    rtClipboardPreviewFile = source;
    rtClipboardPreviewUrl = !source ? '' : typeof source === 'string' ? source : URL.createObjectURL(source);
  }
  return rtClipboardPreviewUrl;
}
function rtPaintClipboardShortcut(button) {
  const pending = window.imageIntake?.clipboardPending();
  const item = pending?.kind === 'link' ? null : pending;
  button.replaceChildren(); button.hidden = !item;
  if (!item) return;
  const label = item.imageSource === 'album' ? _t('上传最新照片') : _t('上传剪贴板图片');
  button.setAttribute('aria-label', label); button.title = label;
  const key = button.dataset.clipboardKey;
  button.disabled = button.dataset.clipboardDisabled === '1' || item.importing || rtImageDraft(key).images.length >= 5 || !!rtImageDraft(key).pending;
  button.append(h('img', { src: rtClipboardPreviewSource(item) || RT_CLIPBOARD_GLYPH, alt: '', 'aria-hidden': 'true' }));
}
/**
 * 快捷按钮可能出现（桌面剪贴板检测或 Android 相册已开启）时，为它预留固定宽度：
 * 它出现 / 消失时右边的账户胶囊、强度权限入口不再被挤得左右跳。两种能力都没开就不预留，不白占位置。
 */
function rtClipboardSlotWanted() {
  return !!(window.imageIntake?.clipboardPending() || window.piClipboardImages?.enabled?.() || window.piRecentPhotos?.enabled?.());
}
function rtPaintClipboardSlots() {
  const wanted = rtClipboardSlotWanted();
  document.querySelectorAll('.rt-attachment-tools').forEach(tools => tools.classList.toggle('has-slot', wanted));
}
window.addEventListener('pi-clipboard-pending-change', () => {
  if (!window.imageIntake?.clipboardPending() && rtClipboardPreviewUrl) rtClipboardPreviewSource(undefined);
  document.querySelectorAll('.rt-clipboard-shortcut').forEach(rtPaintClipboardShortcut);
  rtPaintClipboardSlots();
});
// 能力开关（设置里开 / 关剪贴板、相册）变了：预留的宽度跟着变
window.addEventListener('pi-capabilities-change', rtPaintClipboardSlots);
window.addEventListener('pi-recent-photos-change', rtPaintClipboardSlots);
