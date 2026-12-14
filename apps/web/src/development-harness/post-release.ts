/**
 * 上线后质量（docs/requirements/development-harness §6.3）：门禁只量到「上线」为止，放宽门禁之后需要一个反向指标——
 * **一次上线写下的代码，48 小时内有没有被后面的修复类提交改掉**。比例升高说明拦得不够，问题漏到了线上。
 *
 * - 一次「上线」= 部署历史里一条成功记录的实际上线提交（deployedSha）；同一个提交的多条记录（叠加批次）并成一次。
 * - 这次上线带进来什么 = 上一次上线提交到这一次之间的非合并提交。
 * - 返修按「同一段代码」判，不按「同一个文件」：修复类提交（标题看起来在修问题，和自动反向验证同一个判断）改掉 / 紧挨着插入的那些行，
 *   用 git blame 追到是哪个提交写的；那个提交属于 48 小时内的另一次上线，才算那次上线被返修。
 *   （按文件算在真实数据上是 91%：样式表、设置页这类大文件几乎每次上线都有人改，没有区分度。）
 * - 只看源码：文档、测试、设计日志、入口页的资源版本号不算。
 * - 每次上线的内容由主仓库的 git 算一次后落盘缓存（提交不可变，算过不用重算）；请求里只花有限时间补算，
 *   没算完的在 unknown 里如实说明，并在后台接着补。
 * 只读：不写会话、不改流程，除了自己的缓存文件不落任何东西。
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { DeployHistoryEntry } from "../deploy-history.js";
import { fixSubject, isTestFile } from "./auto-reverse-check.js";

export const POST_RELEASE_WINDOW_MS = 48 * 3_600_000;
/** blame 往回追多久：比观察窗口宽，留出「提交后排队等上线」的时间 */
const BLAME_SINCE_DAYS = 6;
const MAX_FILES_PER_FIX = 8, MAX_RANGES_PER_FILE = 20;

export interface ReleaseRef { sha: string; prev: string; atMs: number; sessionIds: string[] }
/** 修复类提交改到了谁写的行：file 里被改的行最后由 commit 写下 */
export interface FixHit { file: string; commit: string }
export interface ReleaseContent {
  /** 这次上线带进来的非合并提交 */
  commits: string[];
  /** 其中的修复类提交，以及它们改掉的行是哪些（近几天的）提交写的 */
  fixes: Array<{ sha: string; subject: string; hits: FixHit[] }>;
}
export type Release = ReleaseRef & ReleaseContent;

export interface PostReleaseQuality {
  windowHours: number;
  /** 观察窗口已经过完、能下结论的上线次数（只算带了提交的） */
  releases: number;
  /** 其中写下的代码在 48 小时内被别的上线里的修复类提交改掉的次数，及比例 */
  reworked: number; reworkRate: number | null;
  /** 被返修的代码所在的文件，按次数 */
  hotFiles: Array<{ file: string; count: number }>;
  /** 最近几次被返修的上线（给人顺着看） */
  recent: Array<{ sha: string; at: string; sessionIds: string[]; by: { sha: string; subject: string; hours: number }; files: string[] }>;
  /** 窗口还没过完、暂不计入的上线次数 */
  pending: number;
  /** 内容还没算出来的上线次数（首次请求只补算一部分，后台会补齐） */
  unknown: number;
}

const FULL_SHA = /^[a-f0-9]{40}$/i;

/** 部署历史 → 上线序列（旧 → 新）。没有记录实际上线提交的旧日志跳过。 */
export function releasesFromDeploys(deploys: DeployHistoryEntry[]): ReleaseRef[] {
  const ok = deploys.filter((d) => d.ok && d.atMs > 0 && FULL_SHA.test(d.deployedSha ?? "")).sort((a, b) => a.atMs - b.atMs);
  const out: ReleaseRef[] = [];
  for (const d of ok) {
    const sha = d.deployedSha!.toLowerCase();
    const last = out.at(-1);
    if (last?.sha === sha) { if (d.sessionId && !last.sessionIds.includes(d.sessionId)) last.sessionIds.push(d.sessionId); continue; }
    // 第一条没有「上一次上线」可比，只当基准
    out.push({ sha, prev: last?.sha ?? "", atMs: d.atMs, sessionIds: d.sessionId ? [d.sessionId] : [] });
  }
  return out.filter((r) => r.prev);
}

/** 算返修时只看这些：源码与配置。文档、测试、设计日志、入口页（每次上线都改资源版本号）不算。 */
export function isSourcePath(path: string): boolean {
  if (!path || isTestFile(path)) return false;
  if (/\.(?:md|mdx|txt|png|jpe?g|webp|gif|svg|snap|lock)$/i.test(path)) return false;
  if (path.startsWith("docs/") || path.includes("/.design/") || path.startsWith(".design/")) return false;
  if (/(?:^|\/)index\.html$/.test(path) || /(?:^|\/)package-lock\.json$/.test(path)) return false;
  return true;
}

export function postReleaseQuality(releases: Release[], opts: { nowMs: number; sinceMs?: number; windowMs?: number; pending?: number; unknown?: number }): PostReleaseQuality {
  const windowMs = opts.windowMs ?? POST_RELEASE_WINDOW_MS;
  const sorted = [...releases].sort((a, b) => a.atMs - b.atMs);
  const owner = new Map<string, Release>();
  for (const r of sorted) for (const c of r.commits) if (!owner.has(c)) owner.set(c, r);
  // 每次上线第一次被返修的记录：谁修的、隔了多久、哪些文件
  const firstFix = new Map<string, PostReleaseQuality["recent"][number]>();
  const hot = new Map<string, number>();
  for (const later of sorted) {
    for (const fix of later.fixes) {
      const byRelease = new Map<string, Set<string>>();
      for (const h of fix.hits) {
        const r = owner.get(h.commit);
        // 同一次上线里自己改自己是上线前的迭代，不算；超出观察窗口的也不算
        if (!r || r.sha === later.sha || later.atMs <= r.atMs || later.atMs - r.atMs > windowMs) continue;
        byRelease.set(r.sha, (byRelease.get(r.sha) ?? new Set()).add(h.file));
      }
      for (const [sha, files] of byRelease) {
        if (firstFix.has(sha)) continue;
        const r = sorted.find((x) => x.sha === sha)!;
        firstFix.set(sha, { sha, at: new Date(r.atMs).toISOString(), sessionIds: r.sessionIds, by: { sha: fix.sha, subject: fix.subject.slice(0, 80), hours: Math.round(((later.atMs - r.atMs) / 3_600_000) * 10) / 10 }, files: [...files].slice(0, 5) });
      }
    }
  }
  let counted = 0, reworked = 0, pending = opts.pending ?? 0;
  const recent: PostReleaseQuality["recent"] = [];
  for (const r of sorted) {
    if (r.atMs < (opts.sinceMs ?? 0) || !r.commits.length) continue;
    if (r.atMs + windowMs > opts.nowMs) { pending++; continue; }
    counted++;
    const fix = firstFix.get(r.sha);
    if (!fix) continue;
    reworked++; recent.push(fix);
    for (const f of fix.files) hot.set(f, (hot.get(f) ?? 0) + 1);
  }
  return {
    windowHours: Math.round(windowMs / 3_600_000), releases: counted, reworked, reworkRate: counted ? Math.round((reworked / counted) * 1000) / 1000 : null,
    hotFiles: [...hot.entries()].map(([file, count]) => ({ file, count })).sort((a, b) => b.count - a.count || a.file.localeCompare(b.file)).slice(0, 10),
    recent: recent.slice(-8).reverse(), pending, unknown: opts.unknown ?? 0
  };
}

const git = (repoRoot: string, args: string[]): Promise<string> => new Promise((resolve, reject) => {
  execFile("git", ["-c", "core.fsmonitor=false", "-C", repoRoot, ...args], { encoding: "utf8", timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => err ? reject(err) : resolve(stdout));
});

/** `git diff -U0` 的输出 → 每个文件里被改掉的旧行范围（纯插入取插入点前一行：紧挨着改也算同一段代码）。 */
export function oldRanges(diff: string): Map<string, Array<[number, number]>> {
  const out = new Map<string, Array<[number, number]>>();
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("--- ")) { file = line.startsWith("--- a/") ? line.slice(6) : ""; continue; }
    const m = /^@@ -(\d+)(?:,(\d+))? \+/.exec(line);
    if (!m || !file) continue;
    const start = Number(m[1]), count = m[2] === undefined ? 1 : Number(m[2]);
    const range: [number, number] | undefined = count > 0 ? [start, start + count - 1] : start >= 1 ? [start, start] : undefined;
    if (range) out.set(file, [...(out.get(file) ?? []), range]);
  }
  return out;
}

/** 一个修复类提交改掉的行是谁写的：只追近 BLAME_SINCE_DAYS 天（更早的和返修无关，也省时间）。 */
async function fixHits(repoRoot: string, sha: string, files: string[]): Promise<FixHit[]> {
  const source = files.filter(isSourcePath).slice(0, MAX_FILES_PER_FIX);
  if (!source.length) return [];
  const when = Number((await git(repoRoot, ["show", "-s", "--format=%ct", sha])).trim());
  const ranges = oldRanges(await git(repoRoot, ["diff", "-U0", "--no-renames", `${sha}^`, sha, "--", ...source]));
  const hits = new Map<string, FixHit>();
  for (const [file, list] of ranges) {
    const args = ["blame", "-l", "-s", `--since=${when - BLAME_SINCE_DAYS * 86_400}`, ...list.slice(0, MAX_RANGES_PER_FILE).flatMap(([a, b]) => ["-L", `${a},${b}`]), `${sha}^`, "--", file];
    let out = "";
    try { out = await git(repoRoot, args); } catch { continue; }
    // 以 ^ 开头的是 --since 边界之外的提交：不追
    for (const l of out.split("\n")) { const m = /^([a-f0-9]{40}) /.exec(l); if (m) hits.set(`${file}\u0001${m[1]}`, { file, commit: m[1]! }); }
  }
  return [...hits.values()];
}

/** 一次上线带进来的提交，以及其中修复类提交改到了谁写的行。读不出来返回 undefined。 */
export async function readReleaseContent(repoRoot: string, prev: string, sha: string): Promise<ReleaseContent | undefined> {
  try {
    const out = await git(repoRoot, ["log", "--no-merges", "--no-renames", "--name-only", "--format=%x00%H%x09%s", "-n", "200", `${prev}..${sha}`]);
    const commits: string[] = [], fixes: ReleaseContent["fixes"] = [];
    for (const block of out.split("\0")) {
      if (!block.trim()) continue;
      const [first = "", ...rest] = block.split("\n");
      const tab = first.indexOf("\t");
      const commit = first.slice(0, tab), subject = first.slice(tab + 1).trim();
      if (!FULL_SHA.test(commit)) continue;
      commits.push(commit);
      if (!fixSubject([subject])) continue;
      fixes.push({ sha: commit, subject: subject.slice(0, 120), hits: await fixHits(repoRoot, commit, rest.map((f) => f.trim()).filter(Boolean)) });
    }
    return { commits, fixes };
  } catch { return undefined; }
}

/** 落盘缓存：键是「上一次..这一次」，提交不可变所以永不过期；只留最近 3000 条。 */
export class ReleaseContentCache {
  private data: Record<string, ReleaseContent> | undefined;
  private filling: Promise<unknown> | undefined;
  constructor(private readonly opts: { repoRoot: string; file?: string | undefined; read?: typeof readReleaseContent }) {}

  private load(): Record<string, ReleaseContent> {
    if (this.data) return this.data;
    let data: unknown;
    try { data = this.opts.file ? JSON.parse(readFileSync(this.opts.file, "utf8")) : {}; } catch { data = {}; }
    this.data = data && typeof data === "object" ? data as Record<string, ReleaseContent> : {};
    return this.data;
  }

  private save(): void {
    if (!this.opts.file || !this.data) return;
    try {
      const keys = Object.keys(this.data);
      if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete this.data[k];
      mkdirSync(dirname(this.opts.file), { recursive: true });
      const tmp = `${this.opts.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.data));
      renameSync(tmp, this.opts.file);
    } catch { /* 缓存写不进去：下次重算 */ }
  }

  /** 给上线序列补上内容：新的先补，花到 budgetMs 就停；返回补齐了的和还缺的数量。 */
  async fill(refs: ReleaseRef[], budgetMs = 1_500): Promise<{ releases: Release[]; unknown: number }> {
    const data = this.load();
    const started = Date.now();
    let added = 0, unknown = 0;
    const out: Release[] = [];
    for (const r of [...refs].sort((a, b) => b.atMs - a.atMs)) {
      const key = `${r.prev}..${r.sha}`;
      let c: ReleaseContent | undefined = data[key];
      if (!c && Date.now() - started < budgetMs) {
        c = await (this.opts.read ?? readReleaseContent)(this.opts.repoRoot, r.prev, r.sha);
        if (c) { data[key] = c; added++; if (added % 25 === 0) this.save(); }
      }
      if (c) out.push({ ...r, ...c }); else unknown++;
    }
    if (added) this.save();
    return { releases: out.reverse(), unknown };
  }

  /** 请求里没补完的，后台接着补（同时只有一轮）；不等结果。 */
  fillInBackground(refs: ReleaseRef[], budgetMs = 10 * 60_000): void {
    if (this.filling) return;
    this.filling = this.fill(refs, budgetMs).catch(() => undefined).finally(() => { this.filling = undefined; });
  }
}

/** 报告里的一段（研发基线 Markdown 用）。 */
export function renderPostReleaseMarkdown(q: PostReleaseQuality): string {
  const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);
  return [
    `## 上线后质量（上线后 ${q.windowHours} 小时内）`, "",
    `- 能下结论的上线：${q.releases} 次（另有 ${q.pending} 次观察窗口还没过完${q.unknown ? `，${q.unknown} 次内容还没算出来` : ""}）`,
    `- 写下的代码被别的上线里的修复类提交改掉：${q.reworked} 次，返修率 ${pct(q.reworkRate)}`, "",
    ...(q.hotFiles.length ? ["被返修的代码所在的文件：", "", "| 文件 | 次数 |", "| --- | ---: |", ...q.hotFiles.map((h) => `| \`${h.file}\` | ${h.count} |`), ""] : []),
    ...(q.recent.length ? ["最近被返修的上线：", "", ...q.recent.map((r) => `- ${r.sha.slice(0, 7)}（${r.at.slice(0, 10)}）${r.by.hours} 小时后被 ${r.by.sha.slice(0, 7)}「${r.by.subject}」改到：${r.files.map((f) => `\`${f}\``).join("、")}`), ""] : []),
    "口径：一次上线 = 部署历史里一条成功记录的实际上线提交；返修 = 后面另一次上线里的修复类提交（标题在修问题）改掉或紧挨着改了这次上线写下的行（git blame 追到行，只看源码，文档 / 测试 / 设计日志 / 入口页资源版本号不算）。", ""
  ].join("\n");
}
