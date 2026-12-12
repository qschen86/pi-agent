import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { invokeStructured, type ModelInvocationPort, type RoleModelConfig } from "@pi-agent/model-port";
import { DESIGN_VISUAL_CATEGORIES, type DesignVisualCategory, type DesignVisualFinding, type DesignVisualReviewInput, type DesignVisualReviewResult, type DesignVisualReviewer, type DesignVisualSeverity } from "@pi-agent/runtime-sessions";

/**
 * 应用界面 AI 视觉评审（Design Harness 升级 V2.0 · WP9，L2）宿主侧：
 *   - 拿 L1 截好的截图（演示夹具、脱敏），挑最多 8 张，连同应用设计规范摘要、5 条原则与人工检查项标题，交给看图模型；
 *   - 输出统一的「可定位问题」合同（严重程度 / 类别 / 页面与视口主题 / 位置 / 依据 / 建议）；
 *   - 结果与截图副本存进宿主诊断目录（不进工作区），设计 harness 页面与回合末提醒都读这里。
 * 只记录，不拦部署；模型调用失败如实记「没评成」。
 */

const HOST_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const DESIGN_REVIEW_PROMPT_VERSION = "ui-visual-review@2";   // @2：带上人判过「不是问题」的结论
export const DESIGN_REVIEW_CONFIG: RoleModelConfig = { role: "visualReviewer", provider: "deepseek", model: "deepseek-flash", thinking: "high", promptVersion: DESIGN_REVIEW_PROMPT_VERSION, schemaVersion: "ui-visual-review@1", timeoutMs: 300_000, maxAttempts: 2 };
export const MAX_REVIEW_IMAGES = 8;
export const MAX_REVIEW_FINDINGS = 12;
/** 截图副本只留最近这么多次评审，旧的删掉。 */
export const KEEP_REVIEW_SHOTS = 60;
const REVIEW_IMAGE_LIMITS = { maxImages: MAX_REVIEW_IMAGES, maxWidth: 1600, maxHeight: 1000, maxBytes: 16 * 1024 * 1024 };
const SEVERITIES: readonly DesignVisualSeverity[] = ["major", "minor", "suggestion"];

export interface ReviewShot { name: string; file: string; appId: string; route: string; viewport: string; theme: string; state: string }
export interface DesignReviewRecord {
  id: string;
  at: string;
  source: "turn-end" | "manual";
  session?: string;
  turnNo?: number;
  status: "ok" | "failed";
  reason?: string;
  apps: string[];
  routes: string[];
  shots: Array<Omit<ReviewShot, "file">>;
  findings: DesignVisualFinding[];
  summary?: string;
  model: string;
  promptVersion: string;
  durationMs: number;
}

export interface AppReg { appId: string; name?: string; workspace: string; themes?: string[] }
export function registry(root: string): AppReg[] {
  for (const base of [root, HOST_ROOT]) {
    try { return (JSON.parse(readFileSync(join(base, "skills/platform/ui-design-refinement/targets.json"), "utf8")).targets as AppReg[]).filter((t) => t && typeof t.appId === "string"); } catch { /* 换一个根 */ }
  }
  return [];
}

const slugOf = (route: string): string => route.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home";

/** 截图文件名形如 <appId>-<路由 slug>-<phone|pc>-<light|dark>-<状态>.png（scripts/design-polish.mjs）。 */
export function parseShotName(file: string, apps: readonly string[], routes: readonly string[]): ReviewShot | undefined {
  const name = basename(file);
  const m = /^(.+)-(phone|pc)-(light|dark)-([a-z0-9-]+)\.png$/i.exec(name);
  if (!m) return undefined;
  const head = m[1]!;
  const appId = [...apps].sort((a, b) => b.length - a.length).find((id) => head === id || head.startsWith(`${id}-`));
  if (!appId) return undefined;
  const slug = head === appId ? "home" : head.slice(appId.length + 1);
  const route = routes.map((r) => (r.includes(":") && !r.startsWith("/") ? r.slice(r.indexOf(":") + 1) : r)).find((r) => slugOf(r) === slug) ?? `/${slug.replace(/_/g, "/")}`;
  return { name, file, appId, route, viewport: m[2]!, theme: m[3]!, state: m[4]! };
}

/** 挑图：每个页面先拿初始态的 手机浅 / 手机夜 / PC 浅 / PC 夜，轮流取，最多 8 张。 */
export function pickShots(shots: readonly ReviewShot[], max = MAX_REVIEW_IMAGES): ReviewShot[] {
  const order = ["phone-light", "phone-dark", "pc-light", "pc-dark"];
  const byRoute = new Map<string, ReviewShot[]>();
  for (const s of shots) {
    const k = `${s.appId}:${s.route}`;
    byRoute.set(k, [...(byRoute.get(k) ?? []), s]);
  }
  for (const list of byRoute.values()) list.sort((a, b) => (a.state === "initial" ? 0 : 1) - (b.state === "initial" ? 0 : 1) || order.indexOf(`${a.viewport}-${a.theme}`) - order.indexOf(`${b.viewport}-${b.theme}`));
  const out: ReviewShot[] = [];
  for (let i = 0; out.length < max; i++) {
    let added = false;
    for (const list of byRoute.values()) if (list[i] && out.length < max) { out.push(list[i]!); added = true; }
    if (!added) break;
  }
  return out;
}

function excerpt(file: string, max: number): string {
  try { const t = readFileSync(file, "utf8"); return t.length > max ? `${t.slice(0, max)}\n……（截断）` : t; } catch { return ""; }
}
function headings(file: string, re: RegExp): string[] {
  try { return readFileSync(file, "utf8").split("\n").filter((l) => re.test(l)).map((l) => l.replace(/^#+\s*/, "").trim()); } catch { return []; }
}

export const REVIEW_SYSTEM = `你是合己平台的界面视觉评审。你会看到同一批改动页面在手机 / 电脑、浅色 / 夜间下的截图，以及这个应用的设计规范摘要、平台设计原则和人工检查项。
只根据截图和给定规范判断，找出「机器断言查不出、但用户一眼能看出」的视觉与体验问题：层级与主操作、间距与对齐、颜色与对比度、字号与字重、同应用内一致性、空 / 错 / 加载态、文案、AI 模板化套路、夜间模式。
规则：
- 每条问题必须能在某张截图里指出位置（where 用人话描述区域，例如「顶部第二行筛选胶囊」）；看不到的交互、动效、点击后的状态不要猜。
- 溢出、横向滚动、图片坏、文字被裁切这类已经有自动检查，除非截图里非常明显，不要重复报。
- 以规范为准：与规范一致的设计选择不是问题；规范没写的审美偏好只能记为 suggestion。
- severity：major = 影响使用或明显违背规范（读不清、主操作不明、夜间配色错误、与同应用其他页风格明显不一致）；minor = 细节瑕疵（对齐、节奏、局部拥挤）；suggestion = 可选的改进建议。
- 最多 ${MAX_REVIEW_FINDINGS} 条，按严重程度排序；没有问题就返回空数组，不要硬凑。
- 全部用简体中文。
只输出 JSON：{"findings":[{"shot":截图编号(从1开始),"severity":"major|minor|suggestion","category":"${DESIGN_VISUAL_CATEGORIES.join("|")}","where":"…","message":"…","fix":"…","rule":"PB-0xx / 原则n / token 名，可省略"}],"summary":"一句话总体评价"}`;

/** 人在设置页判过「不是问题」的评审结论（按应用 + 页面）。 */
export interface AcceptedReviewNote { appId: string; route: string; message: string }
/** 按截图涉及的页面取「不是问题」的结论；没有就返回空数组。 */
export type AcceptedNotesOf = (pages: ReadonlyArray<{ appId: string; route: string }>) => AcceptedReviewNote[];

/** 组装提示词：截图清单 + 各应用规范摘要 + 原则 + 人工检查项标题 + 人判过「不是问题」的结论。 */
export function buildReviewPrompt(root: string, shots: readonly ReviewShot[], accepted: readonly AcceptedReviewNote[] = []): string {
  const regs = registry(root);
  const docsRoot = existsSync(join(root, "docs/design/ui-principles.md")) ? root : HOST_ROOT;
  const principles = headings(join(docsRoot, "docs/design/ui-principles.md"), /^## \d/);
  const checks = headings(join(docsRoot, "docs/design/platform-baseline.md"), /^### PB-\d+/);
  const apps = [...new Set(shots.map((s) => s.appId))];
  const appBlocks = apps.map((id) => {
    const reg = regs.find((r) => r.appId === id);
    const system = reg ? excerpt(join(root, reg.workspace, ".design/design-system.md"), 2500) : "";
    return `### ${reg?.name ?? id}（${id}）\n${system || "（这个应用没有 design-system.md，按平台原则判断）"}`;
  });
  return [
    "## 截图",
    ...shots.map((s, i) => `${i + 1}. ${s.appId} ${s.route} · ${s.viewport === "phone" ? "手机 390×844" : "电脑 1280×800"} · ${s.theme === "dark" ? "夜间" : "浅色"}${s.state !== "initial" ? ` · ${s.state}` : ""}`),
    "",
    "## 应用设计规范摘要",
    ...appBlocks,
    "",
    "## 平台设计原则",
    ...principles.map((p) => `- ${p}`),
    "",
    "## 人工检查项",
    ...checks.map((c) => `- ${c}`),
    ...(accepted.length ? [
      "",
      "## 人已确认不算问题（同一页面看到同样的情况不要再报）",
      ...accepted.map((a) => `- ${a.appId} ${a.route}：${a.message}`),
    ] : []),
  ].join("\n");
}

const clip = (v: unknown, n: number): string => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** 校验并规整模型输出；返回问题列表（不合格的条目丢弃，不让坏条目拖垮整次评审）。 */
export function normalizeFindings(value: unknown, shots: readonly ReviewShot[]): { findings: DesignVisualFinding[]; summary?: string } {
  const v = value as { findings?: unknown; summary?: unknown };
  const out: DesignVisualFinding[] = [];
  for (const raw of Array.isArray(v?.findings) ? v.findings : []) {
    const f = raw as Record<string, unknown>;
    const shot = shots[Number(f.shot) - 1];
    const severity = SEVERITIES.includes(f.severity as DesignVisualSeverity) ? f.severity as DesignVisualSeverity : undefined;
    const message = clip(f.message, 200);
    if (!shot || !severity || !message) continue;
    const category = (DESIGN_VISUAL_CATEGORIES as readonly string[]).includes(String(f.category)) ? f.category as DesignVisualCategory : "other";
    out.push({
      severity, category, appId: shot.appId, route: shot.route, viewport: shot.viewport, theme: shot.theme,
      where: clip(f.where, 80), message,
      ...(clip(f.fix, 160) ? { fix: clip(f.fix, 160) } : {}),
      ...(clip(f.rule, 40) ? { rule: clip(f.rule, 40) } : {}),
    });
  }
  out.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
  const summary = clip(v?.summary, 160);
  return { findings: out.slice(0, MAX_REVIEW_FINDINGS), ...(summary ? { summary } : {}) };
}

const recordsFile = (dir: string) => join(dir, "reviews.jsonl");
const shotsDir = (dir: string, id: string) => join(dir, "shots", id);

function pruneShots(dir: string): void {
  try {
    const root = join(dir, "shots");
    const ids = readdirSync(root).filter((n) => /^[a-z0-9-]+$/.test(n)).sort();
    for (const id of ids.slice(0, Math.max(0, ids.length - KEEP_REVIEW_SHOTS))) rmSync(join(root, id), { recursive: true, force: true });
  } catch { /* 清理失败不影响评审 */ }
}

/**
 * 评审一批截图。shots 是绝对路径。先把挑中的截图拷进宿主目录（L1 下次会覆盖工作区里的截图），再调用模型。
 */
export async function reviewDesignShots(opts: { port: ModelInvocationPort; root: string; shots: readonly string[]; routes: readonly string[]; dir: string; source: "turn-end" | "manual"; session?: string; turnNo?: number; now?: () => Date; accepted?: AcceptedNotesOf }): Promise<DesignReviewRecord> {
  const t0 = Date.now();
  const at = (opts.now ?? (() => new Date()))();
  const id = `${at.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`;
  const appIds = registry(opts.root).map((r) => r.appId);
  const parsed = opts.shots.map((f) => parseShotName(f, appIds, opts.routes)).filter((s): s is ReviewShot => !!s && existsSync(s.file));
  const picked = pickShots(parsed);
  const base = { id, at: at.toISOString(), source: opts.source, ...(opts.session ? { session: opts.session } : {}), ...(opts.turnNo ? { turnNo: opts.turnNo } : {}), apps: [...new Set(picked.map((s) => s.appId))], routes: [...new Set(picked.map((s) => s.route))], shots: picked.map(({ file: _f, ...rest }) => rest), model: DESIGN_REVIEW_CONFIG.model, promptVersion: DESIGN_REVIEW_PROMPT_VERSION };
  const finish = (rec: DesignReviewRecord): DesignReviewRecord => {
    try { mkdirSync(opts.dir, { recursive: true }); appendFileSync(recordsFile(opts.dir), JSON.stringify(rec) + "\n"); } catch { /* 记不下来也把结果返回 */ }
    pruneShots(opts.dir);
    return rec;
  };
  if (!picked.length) return finish({ ...base, status: "failed", reason: "没有可评审的截图", findings: [], durationMs: Date.now() - t0 });
  try {
    mkdirSync(shotsDir(opts.dir, id), { recursive: true });
    for (const s of picked) copyFileSync(s.file, join(shotsDir(opts.dir, id), s.name));
  } catch { /* 拷不了截图仍然评审，只是页面上看不到图 */ }
  const images = picked.map((s) => ({ mediaType: "image/png" as const, bytes: new Uint8Array(readFileSync(s.file)) }));
  const result = await invokeStructured<unknown>(opts.port, DESIGN_REVIEW_CONFIG, { system: REVIEW_SYSTEM, prompt: buildReviewPrompt(opts.root, picked, acceptedFor(opts.accepted, picked)), images, imageLimits: REVIEW_IMAGE_LIMITS }, (v) => (v && typeof v === "object" && Array.isArray((v as { findings?: unknown }).findings) ? [] : ["缺少 findings 数组"]));
  if (!result.ok) return finish({ ...base, status: "failed", reason: clip(result.error ?? "模型调用失败", 200), findings: [], durationMs: Date.now() - t0 });
  const { findings, summary } = normalizeFindings(result.value, picked);
  return finish({ ...base, status: "ok", findings, ...(summary ? { summary } : {}), durationMs: Date.now() - t0 });
}

/** 截图涉及的页面上人判过「不是问题」的结论；读不到就当没有（不影响评审本身）。 */
function acceptedFor(of: AcceptedNotesOf | undefined, shots: readonly ReviewShot[]): AcceptedReviewNote[] {
  if (!of) return [];
  const pages = [...new Map(shots.map((s) => [`${s.appId}\0${s.route}`, { appId: s.appId, route: s.route }])).values()];
  try { return of(pages); } catch { return []; }
}

/** 回合末用的评审器：截图路径相对 root。没有模型端口时不启用（返回 undefined）。 */
export function createDesignVisualReviewer(port: ModelInvocationPort | undefined, dir: string, accepted?: AcceptedNotesOf): DesignVisualReviewer | undefined {
  if (!port) return undefined;
  return async (input: DesignVisualReviewInput): Promise<DesignVisualReviewResult> => {
    const rec = await reviewDesignShots({ port, root: input.root, shots: input.shots.map((s) => resolve(input.root, s)), routes: input.routes, dir, source: input.source, ...(accepted ? { accepted } : {}), ...(input.platformSessionId ? { session: input.platformSessionId } : {}), ...(input.turnNo ? { turnNo: input.turnNo } : {}) });
    return rec.status === "ok" ? { status: "ok", reviewId: rec.id, findings: rec.findings, shots: rec.shots.length } : { status: rec.reason === "没有可评审的截图" ? "skipped" : "failed", reason: rec.reason ?? "未知原因" };
  };
}

/** 最近的评审（新到旧）。 */
export function listDesignReviews(dir: string, limit = 20): DesignReviewRecord[] {
  try {
    const rows = readFileSync(recordsFile(dir), "utf8").split("\n").filter(Boolean).slice(-500);
    const out: DesignReviewRecord[] = [];
    for (const line of rows.reverse()) { try { out.push(JSON.parse(line) as DesignReviewRecord); } catch { /* 坏行跳过 */ } if (out.length >= limit) break; }
    return out;
  } catch { return []; }
}

/** 评审截图副本：只允许 <id>/<文件名>.png，防路径穿越。 */
export function reviewShotPath(dir: string, id: string, name: string): string | undefined {
  if (!/^[a-z0-9-]+$/.test(id) || !/^[A-Za-z0-9_.-]+\.png$/.test(name)) return undefined;
  const file = join(shotsDir(dir, id), name);
  try { return statSync(file).isFile() ? file : undefined; } catch { return undefined; }
}

interface PolishRunnerModule { runPolish(opts: { root: string; routes: string[]; targets: Array<{ appId: string; route: string; themes?: string[]; requiredAssets: string[] }>; out?: string; timeoutMs?: number; hostRoot?: string }): Promise<{ status: "ok" | "skipped"; reason?: string; shots: string[]; coverage?: Array<{ status?: string; reason?: string }> }> }

export interface ManualReviewJob { id: string; appId: string; route: string; startedAt: string; state: "running" | "done" | "failed"; reviewId?: string; reason?: string }

/**
 * 手动评审（设置 → 设计 harness）：用宿主的 L1 脚本对指定页面起演示预览截图（手机 / PC × 应用主题），再评审。
 * 同一时间只跑一个；返回的 job 由页面轮询。root 是在线源码树（演示夹具、一次性数据目录，不碰线上数据）。
 */
export class ManualDesignReviews {
  private job: ManualReviewJob | undefined;
  constructor(private readonly opts: { port: ModelInvocationPort | undefined; root: string; dir: string; hostRoot?: string; runner?: () => Promise<PolishRunnerModule>; accepted?: AcceptedNotesOf }) {}
  current(): ManualReviewJob | undefined { return this.job; }
  start(appId: string, route: string): { ok: true; job: ManualReviewJob } | { ok: false; status: 400 | 409 | 503; error: string } {
    if (!this.opts.port) return { ok: false, status: 503, error: "宿主没有配置看图模型，视觉评审不可用" };
    if (this.job?.state === "running") return { ok: false, status: 409, error: "已有一个视觉评审在进行，稍后再试" };
    const reg = registry(this.opts.root).find((r) => r.appId === appId);
    if (!reg) return { ok: false, status: 400, error: `注册表里没有应用 ${appId}` };
    let cleanRoute = String(route || "").trim() || "/";
    if (!/^[#/][A-Za-z0-9_\-/#?=&.]*$/.test(cleanRoute) || cleanRoute.length > 120) return { ok: false, status: 400, error: "页面路径不合法（以 / 或 #/ 开头）" };
    // 主应用是 hash 路由，截图脚本按「/settings」拼成「#/settings」；用户照地址栏填的「#/settings」「/#/settings」先去掉井号，否则会拼成「##/settings」跳回首页。
    if (reg.appId === "heji-web") cleanRoute = cleanRoute.replace(/^\/?#(?=\/)/, "");
    const job: ManualReviewJob = { id: randomBytes(4).toString("hex"), appId, route: cleanRoute, startedAt: new Date().toISOString(), state: "running" };
    this.job = job;
    void this.run(job, reg).catch((e) => { job.state = "failed"; job.reason = clip((e as Error).message, 200); });
    return { ok: true, job };
  }
  private async run(job: ManualReviewJob, reg: AppReg): Promise<void> {
    const hostRoot = this.opts.hostRoot ?? HOST_ROOT;
    const runner = this.opts.runner ? await this.opts.runner() : await import(pathToFileURL(join(hostRoot, "scripts/design-polish.mjs")).href) as PolishRunnerModule;
    const out = join(this.opts.dir, "manual-shots", job.id);
    mkdirSync(out, { recursive: true });
    try {
      const routeKey = reg.appId === "heji-web" ? job.route : `${reg.appId}:${job.route}`;
      const run = await runner.runPolish({ root: this.opts.root, routes: [routeKey], targets: [{ appId: reg.appId, route: job.route, ...(reg.themes ? { themes: reg.themes } : {}), requiredAssets: [] }], out, timeoutMs: 180_000, hostRoot });
      if (run.status !== "ok" || !run.shots.length) { job.state = "failed"; job.reason = run.reason ?? run.coverage?.find((c) => c.reason)?.reason ?? "没截到图（页面打不开或预览没起来）"; return; }
      const rec = await reviewDesignShots({ port: this.opts.port!, root: this.opts.root, shots: run.shots, routes: [routeKey], dir: this.opts.dir, source: "manual", ...(this.opts.accepted ? { accepted: this.opts.accepted } : {}) });
      job.reviewId = rec.id;
      job.state = rec.status === "ok" ? "done" : "failed";
      if (rec.reason) job.reason = rec.reason;
    } finally { rmSync(out, { recursive: true, force: true }); }
  }
}


/** 设计 harness 页面的视觉评审接口：列表 + 手动发起 + 截图副本。权限同设计 harness（需要平台控制权限）。 */
export function mountDesignVisualReview(
  app: import("hono").Hono,
  allowed: (c: import("hono").Context) => boolean,
  options: { dir: string | null; manual: ManualDesignReviews | null; available: boolean },
) {
  const guard = (c: import("hono").Context) => {
    c.header("Cache-Control", "private, no-store");
    return allowed(c) ? null : c.json({ error: "需要平台控制权限才能查看设计规范与源码", code: "RT_FORBIDDEN" }, 403);
  };
  app.get("/api/design-harness/visual-review", (c) => {
    const denied = guard(c); if (denied) return denied;
    const apps = registry(HOST_ROOT).map((r) => ({ appId: r.appId, name: r.name ?? r.appId }));
    return c.json({ available: options.available && !!options.dir, ...(options.available ? {} : { reason: "宿主没有配置看图模型（DeepSeek）" }), job: options.manual?.current() ?? null, reviews: options.dir ? listDesignReviews(options.dir, 20) : [], apps });
  });
  app.post("/api/design-harness/visual-review", async (c) => {
    const denied = guard(c); if (denied) return denied;
    if (!options.manual) return c.json({ error: "视觉评审不可用", code: "unavailable" }, 503);
    let data: { appId?: unknown; route?: unknown } = {};
    try { data = await c.req.json(); } catch { return c.json({ error: "请求体不是 JSON", code: "input" }, 400); }
    const r = options.manual.start(String(data.appId ?? ""), String(data.route ?? ""));
    return r.ok ? c.json({ ok: true, job: r.job }) : c.json({ error: r.error, code: "visual-review" }, r.status);
  });
  app.get("/api/design-harness/visual-review/shots/:id/:name", (c) => {
    const denied = guard(c); if (denied) return denied;
    const file = options.dir ? reviewShotPath(options.dir, c.req.param("id"), c.req.param("name")) : undefined;
    if (!file) return c.json({ error: "截图不存在", code: "NOT_FOUND" }, 404);
    c.header("Content-Type", "image/png");
    c.header("Cache-Control", "private, max-age=86400");
    return c.body(readFileSync(file));
  });
}
