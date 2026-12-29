import { appendFileSync, writeFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { invokeStructured, type ModelInvocationPort, type RoleModelConfig } from "@pi-agent/model-port";
import { DESIGN_VISUAL_CATEGORIES, type DesignVisualCategory, type DesignVisualFinding, type DesignVisualReviewInput, type DesignVisualReviewResult, type DesignVisualReviewer, type DesignVisualSeverity } from "@pi-agent/runtime-sessions";
import { MAX_NEW_PER_PAGE, applyReviewToPage, openIssues, pageKey, pageUnchanged, readIssueLedger, seedPageIssues, storePageShots, writeIssueLedger, type KnownAnswer, type PageIssues, type ReviewIssue, type ShotDiff } from "./design-review-issues.js";

/**
 * 应用界面 AI 视觉评审（Design Harness 升级 V2.0 · WP9，L2）宿主侧：
 *   - 拿 L1 截好的截图（演示夹具、脱敏），挑最多 8 张，连同应用设计规范摘要、5 条原则与人工检查项标题，交给看图模型；
 *   - 输出统一的「可定位问题」合同（严重程度 / 类别 / 页面与视口主题 / 位置 / 依据 / 建议）；
 *   - 结果与截图副本存进宿主诊断目录（不进工作区），设计 harness 页面与回合末提醒都读这里。
 * 只记录，不拦部署；模型调用失败如实记「没评成」。
 */

const HOST_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const DESIGN_REVIEW_PROMPT_VERSION = "ui-visual-review@5";   // @5：以截图证据判断信息层级与取舍，按视口、主题和页面状态核对已知问题。
export const DESIGN_REVIEW_CONFIG: RoleModelConfig = { role: "visualReviewer", provider: "deepseek", model: "deepseek-flash", thinking: "off", maxOutputTokens: 2048, promptVersion: DESIGN_REVIEW_PROMPT_VERSION, schemaVersion: "ui-visual-review@2", timeoutMs: 300_000, maxAttempts: 2 };
export const MAX_REVIEW_IMAGES = 8;
export const MAX_REVIEW_FINDINGS = 12;
/** 每页最多带多少条已知问题进提示词（按最近看到的排）。 */
export const MAX_KNOWN_PER_PAGE = 12;
/** 截图副本只留最近这么多次评审，旧的删掉。 */
export const KEEP_REVIEW_SHOTS = 60;
const REVIEW_IMAGE_LIMITS = { maxImages: MAX_REVIEW_IMAGES, maxWidth: 1600, maxHeight: 1000, maxBytes: 16 * 1024 * 1024 };
const SEVERITIES: readonly DesignVisualSeverity[] = ["major", "minor", "suggestion"];

export interface ReviewShot { name: string; file: string; appId: string; route: string; viewport: string; theme: string; state: string }
/** 评审记录里的一条问题；regressed = 之前评审确认修好过、现在又出现。 */
export type ReviewFinding = DesignVisualFinding & { regressed?: boolean };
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
  /** 回合末评审：只有这次新发现（或修好又出现）的重要问题；手动评审：这些页面现在所有没解决的重要问题 + 这次的一般 / 建议。 */
  findings: ReviewFinding[];
  summary?: string;
  model: string;
  promptVersion: string;
  durationMs: number;
  /** 已知问题这次的结论：还在 / 确认没了 / 评审后这些页面还没解决的总数。 */
  known?: { still: number; gone: number; open: number };
  /** 截图和上次评审时一样、这次没再看的页面（「应用 页面」）。 */
  unchangedPages?: string[];
  /** 按实际图名区分沿用和本次预算没有覆盖的截图，shots 仅列送审图。 */
  reusedShots?: Array<{ name: string; reviewId: string }>;
  deferredShots?: string[];
  /** 所有页面的截图都没变：没调模型、没写进 reviews.jsonl，沿用上次结论。 */
  reused?: boolean;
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
  const matching = new Set(routes.flatMap((r) => r.includes(":") && !r.startsWith("/")
    ? r.startsWith(appId + ":") ? [r.slice(appId.length + 1)] : []
    : [r]).filter(r => slugOf(r) === slug));
  // /a-b 与 /a/b 会生成同一文件名，不能据此断定是哪一页。
  if (matching.size > 1) return undefined;
  const route = [...matching][0] ?? `/${slug.replace(/_/g, "/")}`;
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

const REVIEW_SYSTEM_HEAD = `你是合己平台的界面视觉评审。你会看到同一批改动页面在手机 / 电脑、浅色 / 夜间下的截图，以及这个应用的设计规范摘要、平台设计原则和人工检查项。
只根据截图和给定规范判断，找出「机器断言查不出、但用户一眼能看出」的视觉与体验问题：层级与主操作、间距与对齐、颜色与对比度、字号与字重、同应用内一致性、空 / 错 / 加载态、文案、AI 模板化套路、夜间模式。
规则：
- 先看信息层级和视觉主次：从当前页任务出发，第一眼能否辨认主要内容和下一步？同级按钮或重复强调是否让用户容易选错？只读页不强求按钮。
- 再检查取舍：删除不服务当前决策的重复信息，分组关联项，低频细节按需隐藏，能用已有概念时勿增实体。指出具体冗余及它影响了哪一步，建议优先删减或归并。
- 不能从截图判断的使用频率、隐藏入口和任务意图不要推断。单凭卡片数量、层数或主观偏好不算 major。对照已知问题时，视口、主题、页面状态或区域不匹配，答 unsure。
- 每条问题必须能在某张截图里指出位置（where 用人话描述区域，例如「顶部第二行筛选胶囊」）；看不到的交互、动效、点击后的状态不要猜。
- 溢出、横向滚动、图片坏、文字被裁切这类已经有自动检查，除非截图里非常明显，不要重复报。
- 以规范为准：与规范一致的设计选择不是问题；规范没写的审美偏好只能记为 suggestion。
- severity：major = 影响使用或明显违背规范（读不清、主操作不明、夜间配色错误、与同应用其他页风格明显不一致）；minor = 细节瑕疵（对齐、节奏、局部拥挤）；suggestion = 可选的改进建议。
- 提示词里有「已知问题」一节时：逐条对照现在的截图，在 known 里回答 still（还在）/ gone（截图里已经看不到了）/ unsure（这批截图判断不了）。已知问题不要再写进 findings——同一个问题换个说法也不行；findings 只写清单之外的新问题。`;
const REVIEW_SYSTEM_TAIL = `- 全部用简体中文。where 最多 20 字，message 和 fix 各最多 40 字，summary 最多 50 字。不输出推理过程。
只输出 JSON：{"known":[{"id":"K1","status":"still|gone|unsure"}],"findings":[{"shot":截图编号(从1开始),"severity":"major|minor|suggestion","category":"${DESIGN_VISUAL_CATEGORIES.join("|")}","where":"…","message":"…","fix":"…","rule":"PB-0xx / 原则n / token 名，可省略"}],"summary":"一句话总体评价"}（没有已知问题时 known 给空数组）`;
/** 手动评审：三档都报，给人看全貌。 */
export const REVIEW_SYSTEM = `${REVIEW_SYSTEM_HEAD}
- 最多 ${MAX_REVIEW_FINDINGS} 条，按严重程度排序；没有问题就返回空数组，不要硬凑。
${REVIEW_SYSTEM_TAIL}`;
/** 回合末评审：只采纳重要问题，每页最多 ${MAX_NEW_PER_PAGE} 条新问题。 */
export const REVIEW_SYSTEM_TURN_END = `${REVIEW_SYSTEM_HEAD}
- 这是每轮改动后的自动评审，只采纳 major：severity 如实填写，minor / suggestion 会被直接丢弃，不要为了被采纳而抬高级别；拿不准算不算 major 的不报。
- 每个页面最多报 ${MAX_NEW_PER_PAGE} 条新问题，只留最影响使用的，宁缺毋滥；没有新问题就返回空数组——页面没有新问题是正常情况。
${REVIEW_SYSTEM_TAIL}`;

/** 带进提示词的一条已知问题：K 编号只在这一次评审里有效，对应清单里某一页的某个问题。 */
export interface KnownEntry { kid: string; key: string; issue: ReviewIssue }

/** 人在设置页判过「不是问题」的评审结论（按应用 + 页面）。 */
export interface AcceptedReviewNote { appId: string; route: string; message: string }
/** 按截图涉及的页面取「不是问题」的结论；没有就返回空数组。 */
export type AcceptedNotesOf = (pages: ReadonlyArray<{ appId: string; route: string }>) => AcceptedReviewNote[];

const viewLabel = (viewport?: string, theme?: string): string => [viewport === "phone" ? "手机" : viewport === "pc" ? "电脑" : "", theme === "dark" ? "夜间" : theme === "light" ? "浅色" : ""].filter(Boolean).join(" / ");

/** 组装提示词：截图清单 + 各应用规范摘要 + 原则 + 人工检查项标题 + 这些页面的已知问题 + 人判过「不是问题」的结论。 */
export function buildReviewPrompt(root: string, shots: readonly ReviewShot[], accepted: readonly AcceptedReviewNote[] = [], known: readonly KnownEntry[] = []): string {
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
    ...(known.length ? [
      "",
      "## 已知问题（之前评审报过、还没解决；在 known 里逐条回答，不要再写进 findings）",
      ...known.map((k) => { const [appId, route] = k.key.split("|"); const view = [viewLabel(k.issue.viewport, k.issue.theme), k.issue.state !== "initial" ? k.issue.state : ""].filter(Boolean).join(" / "); return `- ${k.kid} ${appId} ${route}${view ? ` · ${view}` : ""}：${k.issue.where ? `${k.issue.where}——` : ""}${k.issue.message}`; }),
    ] : []),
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
      severity, category, appId: shot.appId, route: shot.route, viewport: shot.viewport, theme: shot.theme, state: shot.state,
      where: clip(f.where, 80), message,
      ...(clip(f.fix, 160) ? { fix: clip(f.fix, 160) } : {}),
      ...(clip(f.rule, 40) ? { rule: clip(f.rule, 40) } : {}),
    });
  }
  out.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
  const summary = clip(v?.summary, 160);
  return { findings: out.slice(0, MAX_REVIEW_FINDINGS), ...(summary ? { summary } : {}) };
}

/** 模型对已知问题的回答：只认这次带进去的编号和三种结论，其余丢弃。 */
export function normalizeKnown(value: unknown, known: readonly KnownEntry[]): Map<string, KnownAnswer> {
  const out = new Map<string, KnownAnswer>();
  const ids = new Set(known.map((k) => k.kid));
  for (const raw of Array.isArray((value as { known?: unknown })?.known) ? (value as { known: unknown[] }).known : []) {
    const id = String((raw as { id?: unknown })?.id ?? "").trim().toUpperCase(), status = String((raw as { status?: unknown })?.status ?? "").trim().toLowerCase();
    if (ids.has(id) && (status === "still" || status === "gone" || status === "unsure")) out.set(id, status);
  }
  return out;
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

const defaultShotDiff: ShotDiff = async (base, cand) => (await import("./design-baselines.js")).diffImages(base, cand);
const issueFinding = (appId: string, route: string, i: ReviewIssue, regressed = false): ReviewFinding => ({
  severity: "major", category: i.category as DesignVisualCategory, appId, route, ...(i.viewport ? { viewport: i.viewport } : {}), ...(i.theme ? { theme: i.theme } : {}), ...(i.state ? { state: i.state } : {}),
  where: i.where, message: i.message, ...(i.fix ? { fix: i.fix } : {}), ...(i.rule ? { rule: i.rule } : {}), ...(regressed ? { regressed: true } : {}),
});

/**
 * 评审一批截图。shots 是绝对路径。先把挑中的截图拷进宿主目录（L1 下次会覆盖工作区里的截图），再调用模型。
 * 每个页面有一份问题清单（design-review-issues.ts）：没解决的问题带进提示词让模型逐条回答，只把新问题当新发现。
 * 回合末评审另外两条：截图和上次评审时一样的页面不再看（全都没变就不调模型、不写记录）；只采纳重要问题，每页最多 3 条新的。
 */
export async function reviewDesignShots(opts: { port: ModelInvocationPort; root: string; shots: readonly string[]; routes: readonly string[]; dir: string; source: "turn-end" | "manual"; session?: string; turnNo?: number; now?: () => Date; accepted?: AcceptedNotesOf; diff?: ShotDiff }): Promise<DesignReviewRecord> {
  const t0 = Date.now();
  const at = (opts.now ?? (() => new Date()))();
  const id = `${at.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`;
  const turnEnd = opts.source === "turn-end";
  const appIds = registry(opts.root).map((r) => r.appId);
  const parsed: ReviewShot[] = [], missing: string[] = [];
  for (const file of opts.shots) {
    const shot = parseShotName(file, appIds, opts.routes);
    if (shot && existsSync(shot.file)) parsed.push(shot);
    else if (file.endsWith(".png")) missing.push(basename(file));
  }
  // 按页面分组，取各页的问题清单（没有就从旧评审记录起一份）
  const groups = new Map<string, { appId: string; route: string; shots: ReviewShot[] }>();
  for (const s of parsed) { const k = pageKey(s.appId, s.route); const g = groups.get(k) ?? { appId: s.appId, route: s.route, shots: [] }; g.shots.push(s); groups.set(k, g); }
  const before = readIssueLedger(opts.dir);
  const legacy = [...groups.keys()].some((k) => !before.pages[k]) ? listDesignReviews(opts.dir, 500) : [];
  const pages = new Map<string, PageIssues>();
  for (const [k, g] of groups) pages.set(k, before.pages[k] ?? seedPageIssues(legacy, g.appId, g.route));
  // 分批看图。逐张沿用有效凭据；从未看过的优先，其次看变动的图，优先补最久没评到的。
  const unchanged: string[] = [];
  const reusedShots: NonNullable<DesignReviewRecord["reusedShots"]> = [];
  const candidates: ReviewShot[] = [];
  const lastReview = (s: ReviewShot) => pages.get(pageKey(s.appId, s.route))?.shotReviewIds?.[s.name] ?? "";
  for (const [k, g] of groups) {
    const count = candidates.length;
    for (const s of g.shots) {
      if (turnEnd && await pageUnchanged(opts.dir, pages.get(k), [s], opts.diff ?? defaultShotDiff)) {
        reusedShots.push({ name: s.name, reviewId: lastReview(s) });
      } else candidates.push(s);
    }
    if (count === candidates.length) unchanged.push(k);
  }
  const ranked = pickShots(candidates, candidates.length);
  if (turnEnd) ranked.sort((a, b) => lastReview(a).localeCompare(lastReview(b)));
  const picked = ranked.slice(0, MAX_REVIEW_IMAGES);
  const deferredShots = [...ranked.slice(MAX_REVIEW_IMAGES).map((s) => s.name), ...missing];
  const openOf = (keys: Iterable<string>, ledger = before): number => [...keys].reduce((n, k) => n + openIssues(ledger.pages[k] ?? pages.get(k)).length, 0);
  const unchangedPages = unchanged.map((k) => k.replace("|", " "));
  const covered = picked.length ? picked : parsed.filter((s) => s.state === "initial");
  const base = { id, at: at.toISOString(), source: opts.source, ...(opts.session ? { session: opts.session } : {}), ...(opts.turnNo ? { turnNo: opts.turnNo } : {}), apps: [...new Set(covered.map((s) => s.appId))], routes: [...new Set(covered.map((s) => s.route))], shots: picked.map(({ file: _f, ...rest }) => rest),
    ...(reusedShots.length ? { reusedShots } : {}), ...(deferredShots.length ? { deferredShots } : {}), model: DESIGN_REVIEW_CONFIG.model, promptVersion: DESIGN_REVIEW_PROMPT_VERSION };
  const finish = (rec: DesignReviewRecord): DesignReviewRecord => {
    try { mkdirSync(opts.dir, { recursive: true }); appendFileSync(recordsFile(opts.dir), JSON.stringify(rec) + "\n"); } catch { /* 记不下来也把结果返回 */ }
    pruneShots(opts.dir);
    return rec;
  };
  if (!parsed.length) return finish({ ...base, status: "failed", reason: "没有可评审的截图", findings: [], durationMs: Date.now() - t0 });
  if (!picked.length && missing.length) return finish({ ...base, status: "failed", reason: `${missing.length} 张截图缺失或无法确定页面`, findings: [], durationMs: Date.now() - t0 });
  // 全都没变：不调模型，也不往 reviews.jsonl 里加一条空记录
  if (!picked.length) {
    const last = reusedShots.map((s) => s.reviewId).sort().at(-1);
    return { ...base, id: last ?? id, status: "ok", findings: [], known: { still: 0, gone: 0, open: openOf(unchanged) }, unchangedPages, reused: true, durationMs: Date.now() - t0 };
  }
  // 原工作区截图会被下一次 L1 覆盖，调用、记录和缓存共用同一份字节。
  const images = picked.map((s) => ({ mediaType: "image/png" as const, bytes: new Uint8Array(readFileSync(s.file)) }));
  try {
    mkdirSync(shotsDir(opts.dir, id), { recursive: true });
    picked.forEach((s, i) => writeFileSync(join(shotsDir(opts.dir, id), s.name), images[i]!.bytes));
  } catch { /* 拷不了截图仍然评审，只是页面上看不到图 */ }
  const reviewedKeys = [...new Set(picked.map((s) => pageKey(s.appId, s.route)))];
  const known: KnownEntry[] = [];
  for (const k of reviewedKeys) for (const issue of openIssues(pages.get(k)).sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, MAX_KNOWN_PER_PAGE)) known.push({ kid: `K${known.length + 1}`, key: k, issue });
  const acceptedNotes = acceptedFor(opts.accepted, picked);
  const deep = !turnEnd || reviewedKeys.length > 1 || known.length > 6;
  const config: RoleModelConfig = deep ? { ...DESIGN_REVIEW_CONFIG, thinking: "high", maxOutputTokens: 8192 } : DESIGN_REVIEW_CONFIG;
  const result = await invokeStructured<unknown>(opts.port, turnEnd ? config : { ...config, promptVersion: "manualVisual@" + config.promptVersion }, { system: turnEnd ? REVIEW_SYSTEM_TURN_END : REVIEW_SYSTEM, prompt: buildReviewPrompt(opts.root, picked, acceptedNotes, known), images, imageLimits: REVIEW_IMAGE_LIMITS }, (v) => (v && typeof v === "object" && Array.isArray((v as { findings?: unknown }).findings) ? [] : ["缺少 findings 数组"]));
  if (!result.ok) return finish({ ...base, status: "failed", reason: clip(result.error ?? "模型调用失败", 200), findings: [], ...(unchangedPages.length ? { unchangedPages } : {}), durationMs: Date.now() - t0 });
  const { findings: raw, summary } = normalizeFindings(result.value, picked);
  const answers = normalizeKnown(result.value, known);
  // 记进清单：重新读一遍（评审期间人可能刚判过「不是问题」），读-改-写在同一个同步段里完成
  const ledger = readIssueLedger(opts.dir);
  const fresh: ReviewFinding[] = [];
  let still = 0, gone = 0;
  for (const k of reviewedKeys) {
    const g = groups.get(k)!;
    const page = ledger.pages[k] ?? pages.get(k)!;
    ledger.pages[k] = page;
    const sent = picked.flatMap((s, i) => pageKey(s.appId, s.route) === k ? [{ ...s, bytes: images[i]!.bytes }] : []);
    const r = applyReviewToPage(page, {
      at: at.toISOString(), reviewId: id,
      answers: new Map(known.filter((e) => e.key === k && answers.has(e.kid)).map((e) => [e.issue.id, answers.get(e.kid)!])),
      // 没写状态的旧问题只在首屏复核。
      seen: new Set(sent.flatMap((s) => [`${s.viewport}-${s.theme}-${s.state}`, ...(s.state === "initial" ? [`${s.viewport}-${s.theme}`] : [])])),
      fresh: raw.filter((f) => f.severity === "major" && f.appId === g.appId && f.route === g.route),
      accepted: acceptedNotes.filter((a) => a.appId === g.appId && a.route === g.route).map((a) => a.message),
      ...(turnEnd ? { maxNew: MAX_NEW_PER_PAGE } : {}),
    });
    still += r.still; gone += r.gone;
    for (const a of r.added) fresh.push(issueFinding(g.appId, g.route, a.issue, a.regressed));
    storePageShots(opts.dir, page, sent, true);
  }
  try { writeIssueLedger(opts.dir, ledger); } catch { /* 清单写不下：这次的结论仍然返回，下次评审会再对一遍 */ }
  // 回合末只留新发现；手动评审给全貌：这些页面所有没解决的重要问题 + 这次的一般 / 建议
  const findings: ReviewFinding[] = turnEnd ? fresh
    : [...reviewedKeys.flatMap((k) => { const g = groups.get(k)!; const added = fresh.filter((f) => f.appId === g.appId && f.route === g.route); return openIssues(ledger.pages[k]).map((i) => added.find((f) => f.message === i.message) ?? issueFinding(g.appId, g.route, i)); }), ...raw.filter((f) => f.severity !== "major")].slice(0, MAX_REVIEW_FINDINGS);
  return finish({ ...base, model: result.attempts.at(-1)?.route?.requestedModel ?? base.model, status: "ok", findings, ...(summary ? { summary } : {}), known: { still, gone, open: openOf(groups.keys(), ledger) }, ...(unchangedPages.length ? { unchangedPages } : {}), durationMs: Date.now() - t0 });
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
    if (rec.status !== "ok") return { status: rec.reason === "没有可评审的截图" ? "skipped" : "failed", reason: rec.reason ?? "未知原因" };
    // open / resolved / reused 给会话时间线用：还有几个已知问题没解决、这次确认修好几个、是不是沿用了上次结论
    const out = { status: "ok" as const, reviewId: rec.id, findings: rec.findings, shots: rec.shots.length, ...(rec.deferredShots?.length ? { deferred: rec.deferredShots.length } : {}), open: rec.known?.open ?? 0, resolved: rec.known?.gone ?? 0, ...(rec.reused ? { reused: true } : {}) };
    return out;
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
