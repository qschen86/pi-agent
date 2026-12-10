import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { parseShotName, registry } from "./design-visual-review.js";

/**
 * 视觉基准库（设计 harness 2.0）：每个页面 × 手机 / 电脑 × 浅色 / 夜间 存一张人确认过的首屏截图。
 *   - 回合结束的界面检查截完图后逐像素和基准比；变化超过阈值记成「待确认」，生成差异高亮图；
 *   - 人在设置 → 设计 harness → 视觉基准里看「基准 / 现在 / 差异」三张图，接受为新基准或保留原基准；
 *   - 还没有基准的页面截到图就记成「新页面」，接受后成为第一张基准（初始化也走这条路：手动采集一批页面再逐个确认）。
 * 只提醒，不拦会话也不拦发布。截图都来自演示夹具（脱敏），存宿主诊断目录，不进仓库。
 */

const HOST_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
/** 判「变了」的像素比例阈值：同一页面连截两次的噪声实测 ≤ 0.012%（一行时间文字），手机上改两三个字约 0.05%。 */
export const BASELINE_THRESHOLD = 0.0005;
/** 单个像素算「变了」：RGB 任一通道差超过这个值（抗锯齿、字体微抖不算）。 */
export const PIXEL_DELTA = 24;
/** 比对记录只留最近这么多次，旧的连同截图一起删。 */
export const KEEP_COMPARES = 40;
/** 手动采集一次最多几个页面（每页 4 张图）。 */
export const MAX_CAPTURE_ROUTES = 12;

export type BaselineViewport = "phone" | "pc";
export type BaselineTheme = "light" | "dark";
export interface BaselineEntry { key: string; appId: string; route: string; viewport: BaselineViewport; theme: BaselineTheme; file: string; sha256: string; width: number; height: number; acceptedAt: string; compareId?: string; session?: string }
export type CompareStatus = "same" | "changed" | "new";
export interface Box { x: number; y: number; w: number; h: number }
export interface CompareItem { key: string; appId: string; route: string; viewport: BaselineViewport; theme: BaselineTheme; status: CompareStatus; ratio?: number; box?: Box; sizeChanged?: boolean; shot?: string; diff?: string; decision?: "accepted" | "kept"; decidedAt?: string; /** 和上一次还没判的同一画面一模一样：照样待确认，但回合提示不再重复提。 */ repeat?: true }
export interface BaselineCompare { id: string; at: string; source: "turn-end" | "capture"; session?: string; turnNo?: number; items: CompareItem[] }
export interface VisualDiffSummary { compareId: string; changed: number; added: number; pages: string[] }

export const baselineKey = (appId: string, route: string, viewport: string, theme: string): string => `${appId}|${route}|${viewport}|${theme}`;
const slug = (s: string): string => s.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home";
const fileOf = (appId: string, route: string, viewport: string, theme: string): string => `${appId.replace(/[^a-z0-9-]+/gi, "_")}--${slug(route)}--${viewport}-${theme}.png`;
const sha256 = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

/* ------------------------------ 像素比对 ------------------------------ */

async function rawOf(file: string): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * 比两张截图：返回变化像素比例和变化区域外框；给了 diffOut 就画一张差异图（现在的画面淡化成灰，变了的像素标红）。
 * 尺寸不同直接算全变（ratio=1）。
 */
export async function diffImages(baseFile: string, candFile: string, diffOut?: string): Promise<{ ratio: number; changed: number; total: number; box?: Box; sizeChanged: boolean }> {
  const [a, b] = await Promise.all([rawOf(baseFile), rawOf(candFile)]);
  if (a.width !== b.width || a.height !== b.height) return { ratio: 1, changed: b.width * b.height, total: b.width * b.height, sizeChanged: true };
  const total = b.width * b.height;
  const out = diffOut ? Buffer.alloc(b.data.length) : undefined;
  let changed = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const d = Math.max(Math.abs(a.data[i]! - b.data[i]!), Math.abs(a.data[i + 1]! - b.data[i + 1]!), Math.abs(a.data[i + 2]! - b.data[i + 2]!));
    const hit = d > PIXEL_DELTA;
    if (hit) { changed++; const x = p % b.width, y = (p - x) / b.width; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (out) {
      if (hit) { out[i] = 230; out[i + 1] = 30; out[i + 2] = 60; out[i + 3] = 255; }
      else { const g = Math.round(0.299 * b.data[i]! + 0.587 * b.data[i + 1]! + 0.114 * b.data[i + 2]!); const v = Math.round(170 + g / 3.2); out[i] = v; out[i + 1] = v; out[i + 2] = v; out[i + 3] = 255; }
    }
  }
  if (out && diffOut) await sharp(out, { raw: { width: b.width, height: b.height, channels: 4 } }).png().toFile(diffOut);
  return { ratio: changed / total, changed, total, sizeChanged: false, ...(changed ? { box: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } } : {}) };
}

/* ------------------------------ 存储 ------------------------------ */

const indexFile = (dir: string) => join(dir, "index.json");
const comparesFile = (dir: string) => join(dir, "compares.json");
const baselineDir = (dir: string) => join(dir, "baselines");
const compareDir = (dir: string, id: string) => join(dir, "compares", id);
const writeJson = (file: string, value: unknown): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2)); renameSync(`${file}.tmp`, file); };

export function readBaselines(dir: string): Record<string, BaselineEntry> {
  try { const v = JSON.parse(readFileSync(indexFile(dir), "utf8")) as { baselines?: Record<string, BaselineEntry> }; return v?.baselines && typeof v.baselines === "object" ? v.baselines : {}; } catch { return {}; }
}
export function readCompares(dir: string): BaselineCompare[] {
  try { const v = JSON.parse(readFileSync(comparesFile(dir), "utf8")) as { compares?: BaselineCompare[] }; return Array.isArray(v?.compares) ? v.compares : []; } catch { return []; }
}
function saveCompares(dir: string, compares: BaselineCompare[]): void {
  const keep = compares.slice(0, KEEP_COMPARES);
  writeJson(comparesFile(dir), { version: 1, compares: keep });
  try {
    const live = new Set(keep.map((c) => c.id));
    for (const id of readdirSync(join(dir, "compares"))) if (!live.has(id)) rmSync(compareDir(dir, id), { recursive: true, force: true });
  } catch { /* 清理失败不影响比对 */ }
}

const appIdsOf = (root = HOST_ROOT): string[] => { const ids = registry(root).map((r) => r.appId); return ids.length ? ids : ["heji-web"]; };

/**
 * 把一批首屏截图和基准比，记一次比对。只看首屏（*-initial.png），状态截图（加载中 / 空 / 出错 / 滚到底）不进基准。
 * 没有任何可比的截图时返回 undefined（不记空记录）。
 */
export async function compareWithBaselines(opts: { dir: string; shots: readonly string[]; routes: readonly string[]; source: "turn-end" | "capture"; session?: string; turnNo?: number; appIds?: readonly string[]; root?: string; threshold?: number; now?: () => Date }): Promise<BaselineCompare | undefined> {
  const at = (opts.now ?? (() => new Date()))();
  const id = `${at.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`;
  const threshold = opts.threshold ?? BASELINE_THRESHOLD;
  const parsed = opts.shots.map((f) => parseShotName(f, opts.appIds ?? appIdsOf(opts.root), opts.routes)).filter((s): s is NonNullable<typeof s> => !!s && s.state === "initial" && existsSync(s.file));
  if (!parsed.length) return undefined;
  const baselines = readBaselines(opts.dir);
  const before = new Map(pendingItems(opts.dir).map((p) => [p.key, p] as const));
  const sameAsBefore = (key: string, status: CompareStatus, file: string): boolean => {
    const prev = before.get(key);
    if (!prev || prev.status !== status || !prev.shot) return false;
    try { return sha256(join(compareDir(opts.dir, prev.compareId), prev.shot)) === sha256(file); } catch { return false; }
  };
  const out = compareDir(opts.dir, id);
  mkdirSync(out, { recursive: true });
  const items: CompareItem[] = [];
  for (const s of parsed) {
    const viewport = s.viewport as BaselineViewport, theme = s.theme as BaselineTheme;
    const key = baselineKey(s.appId, s.route, viewport, theme);
    const name = fileOf(s.appId, s.route, viewport, theme);
    const base = baselines[key];
    const baseFile = base ? join(baselineDir(opts.dir), base.file) : undefined;
    const head = { key, appId: s.appId, route: s.route, viewport, theme };
    if (!baseFile || !existsSync(baseFile)) {
      copyFileSync(s.file, join(out, name));
      items.push({ ...head, status: "new", shot: name, ...(sameAsBefore(key, "new", s.file) ? { repeat: true as const } : {}) });
      continue;
    }
    const diffName = name.replace(/\.png$/, ".diff.png");
    const d = await diffImages(baseFile, s.file, join(out, diffName));
    if (d.ratio <= threshold) { rmSync(join(out, diffName), { force: true }); items.push({ ...head, status: "same", ratio: d.ratio }); continue; }
    copyFileSync(s.file, join(out, name));
    items.push({ ...head, status: "changed", ratio: d.ratio, shot: name, ...(d.sizeChanged ? { sizeChanged: true } : { diff: diffName }), ...(d.box ? { box: d.box } : {}), ...(sameAsBefore(key, "changed", s.file) ? { repeat: true as const } : {}) });
  }
  const record: BaselineCompare = { id, at: at.toISOString(), source: opts.source, ...(opts.session ? { session: opts.session } : {}), ...(opts.turnNo ? { turnNo: opts.turnNo } : {}), items };
  saveCompares(opts.dir, [record, ...readCompares(opts.dir)]);
  return record;
}

/** 一次比对的摘要（回合提示用）：变了几张、新页面几张、涉及哪些页面。和上次没判的一模一样的不重复算。 */
export function summarizeCompare(c: BaselineCompare | undefined): VisualDiffSummary | undefined {
  if (!c) return undefined;
  const changed = c.items.filter((i) => i.status === "changed" && !i.repeat);
  const added = c.items.filter((i) => i.status === "new" && !i.repeat);
  if (!changed.length && !added.length) return { compareId: c.id, changed: 0, added: 0, pages: [] };
  return { compareId: c.id, changed: changed.length, added: added.length, pages: [...new Set([...changed, ...added].map((i) => (i.appId === "heji-web" ? i.route : `${i.appId} ${i.route}`)))] };
}

/**
 * 待确认：每个 key 只看最近一次比对里的结论；变了或新页面、还没人判过、截图还在的才算。
 * 更早的同一 key 记录被新记录取代，不重复提醒。
 */
export function pendingItems(dir: string): Array<CompareItem & { compareId: string; at: string; source: BaselineCompare["source"]; session?: string }> {
  const seen = new Set<string>();
  const out: Array<CompareItem & { compareId: string; at: string; source: BaselineCompare["source"]; session?: string }> = [];
  for (const c of readCompares(dir)) {
    for (const item of c.items) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      if ((item.status === "changed" || item.status === "new") && !item.decision && item.shot && existsSync(join(compareDir(dir, c.id), item.shot))) out.push({ ...item, compareId: c.id, at: c.at, source: c.source, ...(c.session ? { session: c.session } : {}) });
    }
  }
  return out;
}

/**
 * 人的判断：accept = 现在的截图成为新基准；keep = 保留原基准（这次变化不认，通常是要回去改代码）。
 * 只能判这次比对里「变了 / 新页面」且还没判过的条目；返回实际处理了几条。
 */
export function decideBaselines(dir: string, compareId: string, keys: readonly string[], decision: "accept" | "keep", now: () => Date = () => new Date()): { done: number; skipped: string[] } {
  const compares = readCompares(dir);
  const c = compares.find((x) => x.id === compareId);
  if (!c) return { done: 0, skipped: [...keys] };
  const baselines = readBaselines(dir);
  const at = now().toISOString();
  let done = 0;
  const skipped: string[] = [];
  for (const key of keys) {
    const item = c.items.find((i) => i.key === key);
    const src = item?.shot ? join(compareDir(dir, c.id), item.shot) : undefined;
    if (!item || item.decision || (item.status !== "changed" && item.status !== "new") || !src || !existsSync(src)) { skipped.push(key); continue; }
    if (decision === "accept") {
      const file = fileOf(item.appId, item.route, item.viewport, item.theme);
      mkdirSync(baselineDir(dir), { recursive: true });
      copyFileSync(src, join(baselineDir(dir), file));
      const meta = sharpMetaSync(src);
      baselines[key] = { key, appId: item.appId, route: item.route, viewport: item.viewport, theme: item.theme, file, sha256: sha256(src), width: meta.width, height: meta.height, acceptedAt: at, compareId: c.id, ...(c.session ? { session: c.session } : {}) };
    }
    item.decision = decision === "accept" ? "accepted" : "kept";
    item.decidedAt = at;
    done++;
  }
  if (done) { writeJson(indexFile(dir), { version: 1, baselines }); saveCompares(dir, compares); }
  return { done, skipped };
}

/** PNG 宽高直接读文件头（IHDR），不用异步解码。 */
function sharpMetaSync(file: string): { width: number; height: number } {
  try { const b = readFileSync(file); return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }; } catch { return { width: 0, height: 0 }; }
}

/** 读图：基准图（baselines/<文件>）或比对截图（compares/<id>/<文件>），名字白名单防路径穿越。 */
export function baselineImagePath(dir: string, kind: "base" | "compare", a: string, b?: string): string | undefined {
  const okName = (n: string | undefined) => !!n && /^[A-Za-z0-9_.-]+\.png$/.test(n) && !n.includes("..");
  const file = kind === "base" ? (okName(a) ? join(baselineDir(dir), a) : undefined) : (/^[0-9]{14}-[a-f0-9]{6}$/.test(a) && okName(b) ? join(compareDir(dir, a), b!) : undefined);
  if (!file) return undefined;
  try { return statSync(file).isFile() ? file : undefined; } catch { return undefined; }
}

/* ------------------------------ 手动采集（初始化用） ------------------------------ */

interface PolishRunnerModule { runPolish(opts: { root: string; routes: string[]; targets: Array<{ appId: string; route: string; themes?: string[]; requiredAssets: string[] }>; out?: string; timeoutMs?: number; hostRoot?: string }): Promise<{ status: "ok" | "skipped"; reason?: string; shots: string[]; coverage?: Array<{ route?: string; status?: string; reason?: string }> }> }
export interface CaptureJob { id: string; appId: string; routes: string[]; startedAt: string; state: "running" | "done" | "failed"; done: number; compareId?: string; reason?: string; failed?: Array<{ route: string; reason: string }> }

/**
 * 手动采集一批页面（设置 → 设计 harness → 视觉基准）：用宿主的界面检查脚本在演示环境里截首屏，再和基准比；
 * 没有基准的记成「新页面」等人确认。同一时间只跑一个；页面轮询 job。每次只截一个页面，免得截图上限把后面的页面挤掉。
 */
export class BaselineCaptures {
  private job: CaptureJob | undefined;
  constructor(private readonly opts: { root: string; dir: string; hostRoot?: string; runner?: () => Promise<PolishRunnerModule> }) {}
  current(): CaptureJob | undefined { return this.job; }
  start(appId: string, routes: readonly string[]): { ok: true; job: CaptureJob } | { ok: false; status: 400 | 409; error: string } {
    if (this.job?.state === "running") return { ok: false, status: 409, error: "已有一次采集在进行，稍后再试" };
    const reg = registry(this.opts.root).find((r) => r.appId === appId);
    if (!reg) return { ok: false, status: 400, error: `注册表里没有应用 ${appId}` };
    const clean = [...new Set(routes.map((r) => String(r ?? "").trim()).filter(Boolean).map((r) => (appId === "heji-web" ? r.replace(/^\/?#(?=\/)/, "") : r)))];
    if (!clean.length) return { ok: false, status: 400, error: "至少填一个页面路径" };
    if (clean.length > MAX_CAPTURE_ROUTES) return { ok: false, status: 400, error: `一次最多采集 ${MAX_CAPTURE_ROUTES} 个页面` };
    const bad = clean.find((r) => !/^[#/][A-Za-z0-9_\-/#?=&.]*$/.test(r) || r.length > 120);
    if (bad) return { ok: false, status: 400, error: `页面路径不合法：${bad}（以 / 或 #/ 开头，例如 /notes）` };
    const job: CaptureJob = { id: randomBytes(4).toString("hex"), appId, routes: clean, startedAt: new Date().toISOString(), state: "running", done: 0 };
    this.job = job;
    void this.run(job, reg.themes).catch((e) => { job.state = "failed"; job.reason = String((e as Error)?.message ?? e).slice(0, 200); });
    return { ok: true, job };
  }
  private async run(job: CaptureJob, themes?: string[]): Promise<void> {
    const hostRoot = this.opts.hostRoot ?? HOST_ROOT;
    const runner = this.opts.runner ? await this.opts.runner() : await import(pathToFileURL(join(hostRoot, "scripts/design-polish.mjs")).href) as PolishRunnerModule;
    const out = join(this.opts.dir, "capture-shots", job.id);
    mkdirSync(out, { recursive: true });
    const shots: string[] = [];
    const failed: Array<{ route: string; reason: string }> = [];
    try {
      for (const route of job.routes) {
        const routeKey = job.appId === "heji-web" ? route : `${job.appId}:${route}`;
        const run = await runner.runPolish({ root: this.opts.root, routes: [routeKey], targets: [{ appId: job.appId, route, ...(themes ? { themes } : {}), requiredAssets: [] }], out, timeoutMs: 180_000, hostRoot });
        const mine = run.shots.filter((f) => f.endsWith("-initial.png"));
        if (run.status !== "ok" || !mine.length) failed.push({ route, reason: run.reason ?? run.coverage?.find((c) => c.reason)?.reason ?? "没截到图（页面打不开或预览没起来）" });
        shots.push(...mine);
        job.done++;
      }
      const record = await compareWithBaselines({ dir: this.opts.dir, shots, routes: job.routes.map((r) => (job.appId === "heji-web" ? r : `${job.appId}:${r}`)), source: "capture", root: this.opts.root });
      if (record) job.compareId = record.id;
      if (failed.length) job.failed = failed;
      job.state = record ? "done" : "failed";
      if (!record) job.reason = failed[0]?.reason ?? "没截到图";
    } finally { rmSync(out, { recursive: true, force: true }); }
  }
}

/* ------------------------------ 接口 ------------------------------ */

const label = (v: string, t: string): string => `${v === "pc" ? "电脑" : "手机"} · ${t === "dark" ? "夜间" : "浅色"}`;

/** 设计 harness 页面的视觉基准接口。权限同设计 harness（需要平台控制权限）。 */
export function mountDesignBaselines(app: import("hono").Hono, allowed: (c: import("hono").Context) => boolean, options: { dir: string | null; captures: BaselineCaptures | null; root?: string }) {
  const guard = (c: import("hono").Context) => {
    c.header("Cache-Control", "private, no-store");
    return allowed(c) ? null : c.json({ error: "需要平台控制权限才能查看设计规范与源码", code: "RT_FORBIDDEN" }, 403);
  };
  app.get("/api/design-harness/baselines", (c) => {
    const denied = guard(c); if (denied) return denied;
    if (!options.dir) return c.json({ available: false, reason: "宿主没有诊断目录，视觉基准不可用", pending: [], baselines: [], job: null, apps: [] });
    const baselines = Object.values(readBaselines(options.dir)).sort((a, b) => a.appId.localeCompare(b.appId) || a.route.localeCompare(b.route) || a.viewport.localeCompare(b.viewport) || a.theme.localeCompare(b.theme));
    const pending = pendingItems(options.dir).map((p) => ({ ...p, label: label(p.viewport, p.theme), base: baselines.find((b) => b.key === p.key)?.file ?? null }));
    return c.json({ available: true, threshold: BASELINE_THRESHOLD, pending, baselines: baselines.map((b) => ({ ...b, label: label(b.viewport, b.theme) })), job: options.captures?.current() ?? null, apps: appIdsOf(options.root) });
  });
  app.post("/api/design-harness/baselines/decide", async (c) => {
    const denied = guard(c); if (denied) return denied;
    if (!options.dir) return c.json({ error: "视觉基准不可用", code: "unavailable" }, 503);
    let data: { compareId?: unknown; keys?: unknown; decision?: unknown } = {};
    try { data = await c.req.json(); } catch { return c.json({ error: "请求体不是 JSON", code: "input" }, 400); }
    const decision = data.decision === "accept" || data.decision === "keep" ? data.decision : undefined;
    const keys = Array.isArray(data.keys) ? data.keys.map(String).slice(0, 200) : [];
    if (!decision || typeof data.compareId !== "string" || !keys.length) return c.json({ error: "要给出比对编号、条目和决定（accept / keep）", code: "input" }, 400);
    const r = decideBaselines(options.dir, data.compareId, keys, decision);
    if (!r.done) return c.json({ error: "这些条目已经判过或截图已过期，刷新后再看", code: "stale", skipped: r.skipped }, 409);
    return c.json({ ok: true, ...r });
  });
  app.post("/api/design-harness/baselines/capture", async (c) => {
    const denied = guard(c); if (denied) return denied;
    if (!options.captures) return c.json({ error: "视觉基准采集不可用", code: "unavailable" }, 503);
    let data: { appId?: unknown; routes?: unknown } = {};
    try { data = await c.req.json(); } catch { return c.json({ error: "请求体不是 JSON", code: "input" }, 400); }
    const routes = Array.isArray(data.routes) ? data.routes.map(String) : String(data.routes ?? "").split(/[\s,，、]+/);
    const r = options.captures.start(String(data.appId ?? ""), routes);
    return r.ok ? c.json({ ok: true, job: r.job }) : c.json({ error: r.error, code: "capture" }, r.status);
  });
  const sendImage = (c: import("hono").Context, file: string | undefined) => {
    if (!file) return c.json({ error: "图片不存在", code: "NOT_FOUND" }, 404);
    c.header("Content-Type", "image/png");
    c.header("Cache-Control", "private, max-age=600");
    return c.body(readFileSync(file));
  };
  app.get("/api/design-harness/baselines/base/:name", (c) => { const denied = guard(c); if (denied) return denied; return sendImage(c, options.dir ? baselineImagePath(options.dir, "base", c.req.param("name")) : undefined); });
  app.get("/api/design-harness/baselines/compare/:id/:name", (c) => { const denied = guard(c); if (denied) return denied; return sendImage(c, options.dir ? baselineImagePath(options.dir, "compare", c.req.param("id"), c.req.param("name")) : undefined); });
}
