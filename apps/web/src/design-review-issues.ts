import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

/**
 * 视觉评审的「页面问题清单」（评审降噪第 1 步）：
 *   - 每个「应用 + 页面」一份清单，问题有稳定编号；评审时把还没解决的问题带进提示词，模型逐条回答「还在 / 没了」，
 *     另外只报新问题——同一个问题不再每次换个说法重报一遍；
 *   - 记下上次评审时这一页的截图，下次截图没变就沿用结论、不调模型；
 *   - 清单只收「重要」问题：一般 / 建议只留在那一次评审记录里。
 * 存在宿主诊断目录 design-review/issues.json，截图副本在 design-review/pages/<页面>/，都不进工作区。
 */

export type IssueStatus = "open" | "gone" | "accepted";
export interface ReviewIssue {
  /** 页面内稳定编号（P1、P2…），不复用。 */
  id: string;
  category: string;
  viewport?: string;
  theme?: string;
  state?: string;
  where: string;
  message: string;
  fix?: string;
  rule?: string;
  firstAt: string;
  /** 最近一次被评审确认「还在」或新报出来的时间（沿用上次结论不算）。 */
  lastAt: string;
  /** 被评审看到过几次。 */
  seen: number;
  status: IssueStatus;
  closedAt?: string;
  /** 修好过又出现的时间。 */
  reopenedAt?: string;
  /** 最近一次看到它的评审。 */
  reviewId: string;
  /**
   * 人对这条问题的判定（评审降噪第 2 步）：fix = 交给 AI 修；later = 是问题但先放着（不再出现在待办里，评审仍把它当已知问题）。
   * 「不是问题」不记在这里，直接把 status 改成 accepted。
   */
  verdict?: "fix" | "later";
  judgedAt?: string;
}
export interface PageIssues {
  appId: string;
  route: string;
  nextId: number;
  issues: ReviewIssue[];
  /** 最近一次真的调了模型的评审。 */
  reviewedAt?: string;
  reviewId?: string;
  /** 实际送审且模型成功返回的截图：文件名 → sha256 与评审编号。旧版没有逐图凭据，不沿用。 */
  shots: Record<string, string>;
  shotReviewIds?: Record<string, string>;
}
export interface IssueLedger { version: 1; pages: Record<string, PageIssues> }

/** 给清单用的最小问题形状（与评审输出同字段）。 */
export interface IssueFindingInput { severity: string; category: string; appId: string; route: string; viewport?: string; theme?: string; state?: string; where: string; message: string; fix?: string; rule?: string }
export interface PageShot { name: string; file: string; bytes?: Uint8Array }

export const pageKey = (appId: string, route: string): string => `${appId}|${route}`;
/** 回合末每页最多收几条新问题。 */
export const MAX_NEW_PER_PAGE = 3;
/** 每页最多留多少条已关闭的问题（用来认「修好了又出现」）。 */
export const KEEP_CLOSED_PER_PAGE = 30;
/** 文本兜底去重的阈值：线上数据里同一问题换个说法约 0.3–0.5、不同问题约 0.2–0.3，取高一点只拦几乎照抄的。主要的去重靠模型对照已知问题回答。 */
export const SIMILAR_THRESHOLD = 0.4;
/** 截图算「没变」的像素比例上限，与视觉基准同一口径。 */
export const SAME_SHOT_RATIO = 0.0005;

const ledgerFile = (dir: string) => join(dir, "issues.json");
const pageDirOf = (dir: string, key: string) => join(dir, "pages", `${key.replace(/[^a-z0-9-]+/gi, "_").replace(/^_|_$/g, "").slice(0, 60) || "page"}-${createHash("sha1").update(key).digest("hex").slice(0, 8)}`);
const sha256 = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

export function readIssueLedger(dir: string): IssueLedger {
  try {
    const raw = JSON.parse(readFileSync(ledgerFile(dir), "utf8")) as IssueLedger;
    if (raw && raw.version === 1 && raw.pages && typeof raw.pages === "object") return raw;
  } catch { /* 没有或读坏了都当空清单 */ }
  return { version: 1, pages: {} };
}
export function writeIssueLedger(dir: string, ledger: IssueLedger): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${ledgerFile(dir)}.tmp`, JSON.stringify(ledger, null, 2));
  renameSync(`${ledgerFile(dir)}.tmp`, ledgerFile(dir));
}

export const openIssues = (page: PageIssues | undefined): ReviewIssue[] => (page?.issues ?? []).filter((i) => i.status === "open");

/* ------------------------------ 文本相似（兜底去重） ------------------------------ */

const normText = (s: string): string => String(s ?? "").replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
function bigrams(s: string): Map<string, number> {
  const t = normText(s), m = new Map<string, number>();
  for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); }
  return m;
}
/** 两段话的字符二元组重合度（0–1）。 */
export function textSimilarity(a: string, b: string): number {
  if (normText(a) && normText(a) === normText(b)) return 1;
  const A = bigrams(a), B = bigrams(b);
  let inter = 0, na = 0, nb = 0;
  for (const v of A.values()) na += v;
  for (const v of B.values()) nb += v;
  for (const [g, v] of A) inter += Math.min(v, B.get(g) ?? 0);
  return na + nb ? (2 * inter) / (na + nb) : 0;
}
const issueText = (i: { where?: string; message: string }): string => `${i.where ?? ""}${i.message}`;
const sameIssue = (a: { where?: string; message: string }, b: { where?: string; message: string }): boolean =>
  textSimilarity(a.message, b.message) >= SIMILAR_THRESHOLD || textSimilarity(issueText(a), issueText(b)) >= SIMILAR_THRESHOLD;

/* ------------------------------ 从旧评审记录起清单 ------------------------------ */

interface LegacyReview { id: string; at: string; status: string; apps?: string[]; routes?: string[]; findings?: IssueFindingInput[] }

/**
 * 这一页第一次按新口径评审时，从旧评审记录起一份清单：取最后一次报了重要问题的评审（之后已经连续两次没再报的算好了，不起）。
 * 这样旧版「等你拍板」里还挂着的问题会作为已知问题带进提示词，而不是被当成新问题再报一遍。
 */
export function seedPageIssues(reviews: readonly LegacyReview[], appId: string, route: string): PageIssues {
  const page: PageIssues = { appId, route, nextId: 1, issues: [], shots: {} };
  const rows = [...reviews].filter((r) => r.status === "ok" && (r.apps ?? []).includes(appId) && (r.routes ?? []).includes(route)).sort((a, b) => a.at.localeCompare(b.at))
    .map((r) => ({ r, major: (r.findings ?? []).filter((f) => f.severity === "major" && f.appId === appId && f.route === route) }));
  const hits = rows.filter((x) => x.major.length);
  const last = hits.at(-1);
  if (!last || rows.slice(rows.indexOf(last) + 1).length >= 2) return page;
  for (const f of last.major) {
    page.issues.push({
      id: `P${page.nextId++}`, category: f.category, ...(f.viewport ? { viewport: f.viewport } : {}), ...(f.theme ? { theme: f.theme } : {}), ...(f.state ? { state: f.state } : {}),
      where: f.where ?? "", message: f.message, ...(f.fix ? { fix: f.fix } : {}), ...(f.rule ? { rule: f.rule } : {}),
      firstAt: hits.find((h) => h.major.some((m) => sameIssue(m, f)))?.r.at ?? last.r.at, lastAt: last.r.at,
      seen: Math.max(1, hits.filter((h) => h.major.some((m) => sameIssue(m, f))).length), status: "open", reviewId: last.r.id,
    });
  }
  return page;
}

/* ------------------------------ 截图有没有变 ------------------------------ */

export type ShotDiff = (baseFile: string, candFile: string) => Promise<{ ratio: number }>;

/**
 * 这一页的截图和上次评审时一样吗：每张现在的截图都要在上次的记录里，且内容相同（字节相同，或像素差在噪声以内）。
 * 没评审过、多了新截图、任何一张变了，都算变了。
 */
export async function pageUnchanged(dir: string, page: PageIssues | undefined, shots: readonly PageShot[], diff?: ShotDiff): Promise<boolean> {
  if (!page?.reviewedAt || !shots.length) return false;
  const store = pageDirOf(dir, pageKey(page.appId, page.route));
  for (const s of shots) {
    const was = page.shots[s.name];
    if (!was || !page.shotReviewIds?.[s.name]) return false;
    let now: string;
    try { now = sha256(s.file); } catch { return false; }
    if (now === was) continue;
    const copy = join(store, s.name);
    if (!diff || !existsSync(copy)) return false;
    try {
      if (sha256(copy) !== was) return false;
      const { ratio } = await diff(copy, s.file);
      if (!Number.isFinite(ratio) || ratio < 0 || ratio > SAME_SHOT_RATIO) return false;
    } catch { return false; }
  }
  return true;
}

/** 只写模型实际看过的版本。分批评审保留其他批次已看的图，不信任旧版全页缓存。 */
export function storePageShots(dir: string, page: PageIssues, shots: readonly PageShot[], merge = false): void {
  const store = pageDirOf(dir, pageKey(page.appId, page.route));
  const ids = merge ? { ...page.shotReviewIds } : {};
  const next = Object.fromEntries(Object.entries(page.shots).filter(([name]) => ids[name]));
  try {
    mkdirSync(store, { recursive: true });
    for (const s of shots) {
      if (!page.reviewId) continue;
      const bytes = s.bytes ?? readFileSync(s.file);
      writeFileSync(join(store, s.name), bytes);
      next[s.name] = createHash("sha256").update(bytes).digest("hex");
      ids[s.name] = page.reviewId;
    }
    for (const n of readdirSync(store)) if (!(n in next)) rmSync(join(store, n), { force: true });
  } catch { /* 存不下副本：下次就当变了、重新评审 */ }
  page.shots = next;
  page.shotReviewIds = ids;
}

/* ------------------------------ 把一次评审的结论记进清单 ------------------------------ */

export type KnownAnswer = "still" | "gone" | "unsure";
export interface ApplyInput {
  at: string;
  reviewId: string;
  /** 模型对已知问题的回答：问题编号 → 结论。 */
  answers: ReadonlyMap<string, KnownAnswer>;
  /** 这次评审实际交给模型的截图覆盖了哪些「视口-主题-状态」；没看到对应截图的问题不改状态。 */
  seen: ReadonlySet<string>;
  /** 模型新报的重要问题（这一页的）。 */
  fresh: readonly IssueFindingInput[];
  /** 人判过「不是问题」的结论（这一页的）。 */
  accepted?: readonly string[];
  /** 每页最多收几条新问题；不传不限。 */
  maxNew?: number;
}
export interface ApplyResult {
  /** 真正新增的 + 修好又出现的。 */
  added: Array<{ issue: ReviewIssue; regressed: boolean }>;
  still: number;
  gone: number;
}

const visible = (i: ReviewIssue, seen: ReadonlySet<string>): boolean =>
  !i.viewport || !i.theme || seen.has([i.viewport, i.theme, i.state].filter(Boolean).join("-"));

export function applyReviewToPage(page: PageIssues, input: ApplyInput): ApplyResult {
  const touched = new Set<string>();
  let still = 0, gone = 0;
  const confirm = (i: ReviewIssue): void => {
    if (touched.has(i.id)) return;
    touched.add(i.id); i.seen += 1; i.lastAt = input.at; i.reviewId = input.reviewId;
  };
  for (const i of page.issues) {
    if (i.status !== "open") continue;
    const a = input.answers.get(i.id);
    if (!a || a === "unsure" || !visible(i, input.seen)) continue;
    if (a === "still") { confirm(i); still++; }
    else { i.status = "gone"; i.closedAt = input.at; touched.add(i.id); gone++; }
  }
  const added: ApplyResult["added"] = [];
  for (const f of input.fresh) {
    if ((input.accepted ?? []).some((m) => textSimilarity(m, f.message) >= SIMILAR_THRESHOLD)) continue;
    const open = page.issues.find((i) => i.status === "open" && sameIssue(i, f));
    if (open) { if (!touched.has(open.id)) { confirm(open); still++; } continue; }   // 已知问题换了个说法：算「还在」，不算新增
    if (page.issues.some((i) => i.status === "accepted" && sameIssue(i, f))) continue;
    if (input.maxNew !== undefined && added.length >= input.maxNew) continue;
    const closed = page.issues.find((i) => i.status === "gone" && !touched.has(i.id) && sameIssue(i, f));
    if (closed) {
      closed.status = "open"; closed.reopenedAt = input.at; delete closed.closedAt; confirm(closed);
      added.push({ issue: closed, regressed: true });
      continue;
    }
    const issue: ReviewIssue = {
      id: `P${page.nextId++}`, category: f.category, ...(f.viewport ? { viewport: f.viewport } : {}), ...(f.theme ? { theme: f.theme } : {}), ...(f.state ? { state: f.state } : {}),
      where: f.where ?? "", message: f.message, ...(f.fix ? { fix: f.fix } : {}), ...(f.rule ? { rule: f.rule } : {}),
      firstAt: input.at, lastAt: input.at, seen: 1, status: "open", reviewId: input.reviewId,
    };
    touched.add(issue.id);
    page.issues.push(issue);
    added.push({ issue, regressed: false });
  }
  const closed = page.issues.filter((i) => i.status !== "open").sort((a, b) => (b.closedAt ?? b.lastAt).localeCompare(a.closedAt ?? a.lastAt)).slice(KEEP_CLOSED_PER_PAGE);
  if (closed.length) page.issues = page.issues.filter((i) => !closed.includes(i));
  page.reviewedAt = input.at;
  page.reviewId = input.reviewId;
  return { added, still, gone };
}

/** 人在「等你拍板」判了「不是问题」：把这一页对应的未解决问题标成已接受，之后不进提示词的已知问题、也不再出卡片。返回标了几条。 */
export function acceptPageIssues(dir: string, appId: string, route: string, messages: readonly string[], now = new Date()): number {
  const ledger = readIssueLedger(dir);
  const page = ledger.pages[pageKey(appId, route)];
  if (!page) return 0;
  let n = 0;
  for (const i of page.issues) {
    if (i.status !== "open") continue;
    if (!messages.some((m) => normText(m) === normText(i.message) || normText(i.message).startsWith(normText(m)) && normText(m).length >= 12)) continue;
    i.status = "accepted"; i.closedAt = now.toISOString(); n++;
  }
  if (n) writeIssueLedger(dir, ledger);
  return n;
}

/* ------------------------------ 逐条判定（评审降噪第 2 步） ------------------------------ */

/** fix = 去修；later = 先放着；not-issue = 不是问题；reopen = 撤回之前的「先放着 / 去修」，重新等判定。 */
export type IssueVerdict = "fix" | "later" | "not-issue" | "reopen";
export const ISSUE_VERDICTS: readonly IssueVerdict[] = ["fix", "later", "not-issue", "reopen"];
export interface JudgementRow { at: string; appId: string; route: string; issueId: string; verdict: IssueVerdict; message: string }

const judgementsFile = (dir: string) => join(dir, "judgements.jsonl");
/** 判定流水最多留这么大，超过只留后一半（一行一条判定，够算认可率和做校准集）。 */
const JUDGEMENTS_MAX_BYTES = 1024 * 1024;

/**
 * 逐条判定：只动还没解决的问题（open），返回实际判了哪几条。
 * 每次判定追加一行到 judgements.jsonl——认可率从这里算，第 3 步的校准集也从这里取。
 */
export function judgeIssues(dir: string, appId: string, route: string, ids: readonly string[], verdict: IssueVerdict, now = new Date()): ReviewIssue[] {
  const ledger = readIssueLedger(dir);
  const page = ledger.pages[pageKey(appId, route)];
  if (!page) return [];
  const at = now.toISOString();
  const done: ReviewIssue[] = [];
  for (const i of page.issues) {
    if (i.status !== "open" || !ids.includes(i.id)) continue;
    if (verdict === "reopen") { if (!i.verdict) continue; delete i.verdict; delete i.judgedAt; }
    else if (verdict === "not-issue") { i.status = "accepted"; i.closedAt = at; delete i.verdict; i.judgedAt = at; }
    else { if (i.verdict === verdict) continue; i.verdict = verdict; i.judgedAt = at; }
    done.push(i);
  }
  if (!done.length) return [];
  writeIssueLedger(dir, ledger);
  try {
    const file = judgementsFile(dir);
    try { if (statSync(file).size > JUDGEMENTS_MAX_BYTES) { const rows = readFileSync(file, "utf8").split("\n").filter(Boolean); writeFileSync(file, rows.slice(Math.floor(rows.length / 2)).join("\n") + "\n"); } } catch { /* 还没有流水 */ }
    appendFileSync(file, done.map((i) => JSON.stringify({ at, appId, route, issueId: i.id, verdict, message: i.message } satisfies JudgementRow)).join("\n") + "\n");
  } catch { /* 流水记不下：判定本身已经生效 */ }
  return done;
}

export function readJudgements(dir: string): JudgementRow[] {
  try {
    return readFileSync(judgementsFile(dir), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { const r = JSON.parse(l) as JudgementRow; return r && typeof r.at === "string" && typeof r.issueId === "string" ? [r] : []; } catch { return []; } });
  } catch { return []; }
}

/** 少于这么多条判定不算认可率：两三条的百分比没有意义。 */
export const MIN_JUDGED_FOR_RATE = 5;
export interface ReviewQuality {
  /** 窗口内判过的问题数（同一条问题以最后一次判定为准，撤回的不算）。 */
  judged: number;
  /** 其中人认可是问题的（去修 + 先放着）。 */
  agreed: number;
  /** 认可率 0–1；判定太少时为 null。 */
  rate: number | null;
  /** 窗口内按问题清单做的回合末评审次数，以及平均每次新报几条重要问题。 */
  reviews: number;
  avgNew: number | null;
}

/** 评审准不准（认可率）、吵不吵（每次新报条数）。reviews 传评审记录（只算带 known 的回合末记录）。 */
export function reviewQuality(dir: string, reviews: ReadonlyArray<{ at: string; status: string; source?: string; findings?: unknown[]; known?: unknown }>, sinceMs: number): ReviewQuality {
  const last = new Map<string, IssueVerdict>();
  for (const r of readJudgements(dir)) {
    if (Date.parse(r.at) < sinceMs) continue;
    const k = `${r.appId}|${r.route}|${r.issueId}`;
    if (r.verdict === "reopen") last.delete(k); else last.set(k, r.verdict);
  }
  const judged = last.size, agreed = [...last.values()].filter((v) => v !== "not-issue").length;
  const rows = reviews.filter((r) => r.status === "ok" && r.source === "turn-end" && r.known && Date.parse(r.at) >= sinceMs);
  const total = rows.reduce((n, r) => n + (Array.isArray(r.findings) ? r.findings.length : 0), 0);
  return { judged, agreed, rate: judged >= MIN_JUDGED_FOR_RATE ? agreed / judged : null, reviews: rows.length, avgNew: rows.length ? Math.round((total / rows.length) * 10) / 10 : null };
}
