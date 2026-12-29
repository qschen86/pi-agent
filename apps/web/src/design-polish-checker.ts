import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { designPolishFingerprint, designPolishLedgerEntries, keepPassedEntries, isPolishUiFile, POLISH_RECORD_FILE, MAX_POLISH_ROUTES, type DesignPolishChecker, type DesignPolishProblem, type DesignPolishResult } from "@pi-agent/runtime-sessions";

import { applyPolishRulings, planPolishTargets, fileCoverage, GLOBAL_SAMPLE_ROUTES, type PolishRulingLike, type PolishTarget, type TargetResult } from "../../../scripts/design-polish-targets.mjs";
import { activeRevisionOf, grantView, readGrants } from "./design-grants.js";

const execFileAsync = promisify(execFile);
const HOST_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PAGE_PROBE = "skills/platform/ui-design-refinement/scripts/lib/page-probe.mjs";
const MAX_RECORDED = 50;
/** 检查器规则版本：判定口径一变就升，旧证据会被发布门禁标成 stale-checker。 */
const CHECKER_VERSION = "1.2.0";   // 实际拦截接口、窄屏与关键操作路径。
/** 后台补查（v4.30 P0-d）：回合内预算不够的文件转到后台分批查完。每批几页、单批上限、总时长上限。 */
export const BACKGROUND_MAX_ROUTES = 60;
/** 轮转最多保留后台可查的全部条件。每页两种设备、两个主题、五个状态。 */
const MAX_SHOT_HISTORY = BACKGROUND_MAX_ROUTES * 2 * 2 * 5;
export const BACKGROUND_BATCH_ROUTES = 5;
const BACKGROUND_BATCH_TIMEOUT_MS = 150_000;
export const BACKGROUND_DEADLINE_MS = 10 * 60_000;
/** 剩余时间不够跑完一批时不再开新批，剩下的页面如实记成没查。 */
const BACKGROUND_MIN_BATCH_MS = 30_000;

type FrameRequest = { appId: string; route: string; viewport: string; theme: string; state: string };
interface ShotPlan { previousShots?: string[]; approvedFrames?: FrameRequest[] }

/** 授权只调整既有目标的截图优先级，不增加路由、状态或可访问的文件。 */
function approvedShotRequests(store: string | undefined, session: string | undefined, targets: PolishTarget[]): FrameRequest[] {
  if (!store || !session) return [];
  const requests: FrameRequest[] = [];
  for (const g of readGrants(store)) {
    if (g.sessionId !== session || g.status !== "active" || !g.frames?.length) continue;
    try {
      if (!grantView(g, activeRevisionOf(store, g.appId)).valid) continue;
      for (const { route, viewport, theme, state, file, digest } of g.frames) {
        if (!route || !file || !digest || !["phone", "pc"].includes(viewport) || !["initial", "scrolled", "loading", "empty", "error"].includes(state)) continue;
        const target = targets.find(t => t.appId === g.appId && t.route === route);
        if (!target || !(target.themes ?? ["light", "dark"]).includes(theme) || (target.initialOnly && state !== "initial")) continue;
        requests.push({ appId: target.appId, route: target.route, viewport, theme, state });
      }
    } catch { /* 损坏的授权记录不能让应用页检查停掉 */ }
  }
  return requests;
}

interface PolishRunner {
  runPolish(opts: ShotPlan & { root: string; routes: string[]; targets: PolishTarget[]; timeoutMs?: number; hostRoot?: string }): Promise<{ status: "ok" | "skipped"; reason?: string; problems: DesignPolishProblem[]; advisories: DesignPolishProblem[]; shots: string[]; plannedShots?: string[]; durationMs: number; coverage?: TargetResult[] }>;
}
interface PageProbe { enumerateRoutes(dir: string): string[] }
type PolishRun = Awaited<ReturnType<PolishRunner["runPolish"]>>;

/**
 * 后台分批：每批 BACKGROUND_BATCH_ROUTES 页各起一次预览和浏览器，单批失败不连累其他批；
 * 总时长到了就停，没跑的页面记成 skipped（原因写清楚），不当作通过。
 */
export async function runPolishInBatches(runner: PolishRunner, opts: ShotPlan & { root: string; routes: string[]; targets: PolishTarget[]; hostRoot?: string; deadlineMs?: number; batchRoutes?: number; batchTimeoutMs?: number; now?: () => number }): Promise<PolishRun & { batches: number }> {
  const now = opts.now ?? Date.now;
  const t0 = now(), deadlineAt = t0 + (opts.deadlineMs ?? BACKGROUND_DEADLINE_MS);
  const size = Math.max(1, opts.batchRoutes ?? BACKGROUND_BATCH_ROUTES);
  const out: PolishRun & { batches: number } = { status: "ok", problems: [], advisories: [], shots: [], durationMs: 0, coverage: [], batches: 0 };
  const minutes = Math.round((opts.deadlineMs ?? BACKGROUND_DEADLINE_MS) / 60_000);
  for (let i = 0; i < opts.targets.length; i += size) {
    const chunk = opts.targets.slice(i, i + size);
    const left = deadlineAt - now();
    if (left < BACKGROUND_MIN_BATCH_MS) {
      out.coverage!.push(...chunk.map((t) => ({ ...t, status: "skipped" as const, reason: `后台补查到了 ${minutes} 分钟上限，这页没来得及查` })));
      continue;
    }
    out.batches++;
    let r: PolishRun;
    const approvedFrames = opts.approvedFrames?.filter(f => chunk.some(t => t.appId === f.appId && t.route === f.route));
    try { r = await runner.runPolish({ root: opts.root, routes: opts.routes, targets: chunk, ...(opts.previousShots ? { previousShots: opts.previousShots } : {}), ...(approvedFrames?.length ? { approvedFrames } : {}), timeoutMs: Math.min(opts.batchTimeoutMs ?? BACKGROUND_BATCH_TIMEOUT_MS, left), ...(opts.hostRoot ? { hostRoot: opts.hostRoot } : {}) }); }
    catch (e) { r = { status: "skipped", reason: String((e as Error)?.message ?? e), problems: [], advisories: [], shots: [], durationMs: 0 }; }
    out.problems.push(...r.problems); out.advisories.push(...r.advisories); out.shots.push(...r.shots);
    if (r.plannedShots) (out.plannedShots ??= []).push(...r.plannedShots);
    const seen = new Set((r.coverage ?? []).map((c) => `${c.appId}:${c.route}`));
    out.coverage!.push(...(r.coverage ?? []), ...chunk.filter((t) => !seen.has(`${t.appId}:${t.route}`)).map((t) => ({ ...t, status: "skipped" as const, reason: r.reason ?? "这一批检查没跑完" })));
  }
  out.durationMs = now() - t0;
  return out;
}

const git = async (root: string, args: string[]): Promise<string> => (await execFileAsync("git", ["-C", root, ...args], { maxBuffer: 16 * 1024 * 1024 })).stdout;

/** 台账已有记录（坏行、读不到都跳过）：只用来判断这份内容是不是已经通过过。 */
function readLedgerRows(file: string): Array<{ path: string; blob: string; status: "passed" | "failed" | "skipped" }> {
  let text = "";
  try { text = readFileSync(file, "utf8"); } catch { return []; }
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { const e = JSON.parse(line); if (e?.path && e?.blob && e?.status) rows.push({ path: e.path, blob: e.blob, status: e.status }); } catch { /* 坏行 */ }
  }
  return rows;
}

/** 相对 main 累计改过的界面文件（含未提交、未跟踪）的 路径 + git blob 哈希。算不出来返回 undefined，不影响检查本身。 */
async function uiFilesVsMain(root: string): Promise<Array<{ path: string; blob: string }> | undefined> {
  try {
    let base = "HEAD";
    try { base = (await git(root, ["merge-base", "HEAD", "main"])).trim() || "HEAD"; } catch { /* 没有 main：只看相对 HEAD 的改动 */ }
    const tracked = (await git(root, ["diff", "--name-only", base])).split("\n");
    const fresh = (await git(root, ["ls-files", "--others", "--exclude-standard"])).split("\n");
    const paths = [...new Set([...tracked, ...fresh].map((p) => p.trim()).filter((p) => p && isPolishUiFile(p)))];
    const out: Array<{ path: string; blob: string }> = [];
    for (const path of paths) {
      try { out.push({ path, blob: (await git(root, ["hash-object", "--", path])).trim() }); } catch { /* 已删除的文件不计入 */ }
    }
    return out;
  } catch { return undefined; }
}

/**
 * 交付前自动打磨检查器（L1）：用宿主自己的 scripts/design-polish.mjs 和界面打磨技能脚本（不执行工作区里的脚本），
 * 起演示预览、浏览器检查改到的页面。脚本或浏览器依赖不在时返回 undefined，整套自动不启用。
 * 动态 import：发行打包不会把宿主脚本静态卷进来。
 */
export interface PolishEvidenceOptions {
  /** v2 证据台账（发布门禁用）；不给就不写证据，只写旧的按文件台账。 */
  evidenceLedgerFile?: string;
  /** revision 表根：没有它就没法把证据绑到生效合同上，证据会被记成未签发。 */
  designRevisionsRoot?: string;
  /** 后台补查的总时长上限（测试用；默认 BACKGROUND_DEADLINE_MS）。 */
  backgroundDeadlineMs?: number;
  /** 界面裁定（人判过「不用修」的先例）：命中的问题按先例放行，不算阻断。读不到就当没有先例。 */
  rulings?: () => readonly PolishRulingLike[];
  /** 本轮按裁定放行了哪些先例（累计命中次数用）。 */
  onRulingHits?: (ids: string[]) => void;
  /** 同会话确认稿对照。只用本轮采集的同条件画面，缺图单独报数。 */
  fidelity?: (o: import("./design-fidelity.js").FidelityInput) => Promise<string | undefined>;
  /** 视觉基准比对：检查通过后把首屏截图和人确认过的基准比，返回变了几张（只提醒不阻断）；出错当没比。 */
  baselines?: (o: { shots: readonly string[]; routes: readonly string[]; root: string; session?: string; turnNo?: number }) => Promise<DesignPolishResult["visual"]>;
}

export async function createDesignPolishChecker(hostRoot = HOST_ROOT, timeoutMs = 90_000, ledgerFile?: string, options: PolishEvidenceOptions = {}): Promise<DesignPolishChecker | undefined> {
  let runner: PolishRunner, probe: PageProbe;
  try {
    runner = await import(pathToFileURL(join(hostRoot, "scripts/design-polish.mjs")).href) as PolishRunner;
    probe = await import(pathToFileURL(join(hostRoot, PAGE_PROBE)).href) as PageProbe;
    await import("playwright");
  } catch { return undefined; }
  return async (root, changed, meta): Promise<DesignPolishResult> => {
    const background = !!meta?.background;
    let registered: Array<{ appId: string; workspace: string; themes?: string[] }> = [];
    try { registered = JSON.parse(readFileSync(join(hostRoot, "skills/platform/ui-design-refinement/targets.json"), "utf8")).targets; } catch { /* 未登记静态应用仍按目录定位 */ }
    const subRoutes: Record<string, string[]> = {};
    for (const path of changed) { const app = path.match(/^apps\/(?!web\/)([^/]+)\//)?.[1]; if (app) subRoutes[app] = probe.enumerateRoutes(join(root, "apps", app)); }
    const plan = planPolishTargets({ root, changed, routes: probe.enumerateRoutes(join(root, "apps/web/public")), targets: registered, subRoutes, maxRoutes: background ? BACKGROUND_MAX_ROUTES : Math.max(MAX_POLISH_ROUTES, GLOBAL_SAMPLE_ROUTES.length) });
    const startedAt = new Date().toISOString();
    // 检查前取哈希，检查后变动的内容不能借用这次结果。
    const blobs: Array<{ path: string; blob: string }> = [];
    for (const path of changed) { try { blobs.push({ path, blob: (await git(root, ["hash-object", "--", path])).trim() }); } catch { /* 删除 */ } }
    const routes = plan.targets.map(t => t.appId === "heji-web" ? t.route : `${t.appId}:${t.route}`);
    // 从旧到新记录各条件最后一次分配预算的次序。仅使用文件名调度，绝不据此读取路径或判通过。
    let previousShots: string[] = [];
    try {
      const record = JSON.parse(readFileSync(join(root, POLISH_RECORD_FILE), "utf8"));
      const history = Array.isArray(record.shotRotation) ? record.shotRotation : record.shots;
      if (Array.isArray(history)) previousShots = history.slice(-MAX_SHOT_HISTORY).filter((s: unknown): s is string => typeof s === "string").map((s: string) => basename(s));
    } catch { /* 首次运行 */ }
    const approvedFrames = approvedShotRequests(options.designRevisionsRoot, meta?.platformSessionId, plan.targets);
    const runnerOptions = { root, routes, targets: plan.targets, previousShots, approvedFrames, hostRoot };
    const ran = !plan.targets.length ? null
      : background ? await runPolishInBatches(runner, { ...runnerOptions, ...(options.backgroundDeadlineMs ? { deadlineMs: options.backgroundDeadlineMs } : {}) })
      : await runner.runPolish({ ...runnerOptions, timeoutMs });
    let rulings: readonly PolishRulingLike[] = [];
    try { rulings = options.rulings?.() ?? []; } catch { /* 读不到先例：照常按问题判 */ }
    const run = applyPolishRulings(ran ?? { status: "skipped" as const, reason: "无法完整覆盖改动页面", problems: [] as DesignPolishProblem[], advisories: [] as DesignPolishProblem[], shots: [] as string[], durationMs: 0, coverage: [] as TargetResult[] }, rulings);
    if (run.ruled.length) { try { options.onRulingHits?.([...new Set(run.ruled.map((p) => p.rulingId))]); } catch { /* 计数失败不影响结论 */ } }
    const fileResults = plan.files.map(file => ({ path: file.path, targets: file.targets, ...fileCoverage(file, run.coverage ?? []) }));
    for (const file of fileResults) {
      const before = blobs.find(b => b.path === file.path);
      try { if (!before || before.blob !== (await git(root, ["hash-object", "--", file.path])).trim()) { file.status = "skipped"; file.reason = "检查期间文件内容发生变化，请重新检查"; } } catch { file.status = "skipped"; file.reason = "检查后无法读取文件"; }
    }
    const files = await uiFilesVsMain(root);
    const status: DesignPolishResult["status"] = fileResults.some(f => f.status === "failed") ? "failed" : fileResults.some(f => f.status !== "passed") ? "skipped" : "passed";
    const journeys = (run.coverage ?? []).flatMap(c => (c.journeys ?? []).map(j => ({ appId: c.appId, route: c.route, ...j })));
    const result: DesignPolishResult = {
      status, routes, fileResults, ...(journeys.length ? { journeys } : {}), problems: run.problems, advisories: run.advisories, ...(run.ruled.length ? { ruled: run.ruled } : {}), shots: run.shots.map((s) => relative(root, s)),
      ...(status === "skipped" ? { reason: fileResults.filter(f => f.status === "skipped").map(f => `${f.path}：${f.reason}`).join("；") } : {}), durationMs: run.durationMs,
      ...(files ? { files: files.map((f) => f.path), fingerprint: designPolishFingerprint(files) } : {})
    };
    if (options.fidelity && meta?.platformSessionId) {
      try {
        const summary = await options.fidelity({ shots: run.shots, routes, root, session: meta.platformSessionId, ...(meta.turnNo ? { turnNo: meta.turnNo } : {}) });
        if (summary) result.fidelity = summary;
      } catch { result.fidelity = "确认稿对照没有完成"; }
    }
    // P2 部署门禁的台账：本轮改过的界面文件，按当前内容哈希各记一条（通过 / 失败 / 没检查）；写不进去不影响检查结果
    if (ledgerFile) {
      try {
        const entries = designPolishLedgerEntries({ files: blobs, result, at: new Date().toISOString(), ...(meta?.platformSessionId ? { session: meta.platformSessionId } : {}) });
        // 已经通过的（路径 + 哈希）不因这次「没检查成」被降级：预算不足 / 预览起不来不是新证据
        const keep = keepPassedEntries(entries, readLedgerRows(ledgerFile));
        if (keep.length) { mkdirSync(dirname(ledgerFile), { recursive: true }); appendFileSync(ledgerFile, `${keep.map((e) => JSON.stringify(e)).join("\n")}\n`); }
      } catch { /* 台账写不进去不影响检查结果 */ }
    }
    // 发布门禁证据（WP7）：候选指纹 + 生效 revision + 规则版本 + 目标矩阵，写宿主证据台账。
    // 算不出指纹的应用明确列进 skipped，不当作已检查。
    let evidence: DesignPolishResult["evidence"];
    if (options.evidenceLedgerFile) {
      try {
        const mod = await import(pathToFileURL(join(hostRoot, "scripts/lib/design-evidence.mjs")).href) as {
          candidateFingerprint(o: { repo: string; rev: string; appId: string; storeRoot?: string }): unknown;
          evidenceFromRun(o: Record<string, unknown>): unknown[];
          writeEvidenceRecords(file: string, records: unknown[]): void;
        };
        const appIds = [...new Set(plan.targets.map((t) => t.appId))];
        const records: unknown[] = [];
        const skippedApp: Array<{ appId: string; reason: string }> = [];
        for (const appId of appIds) {
          let fingerprint: unknown;
          try { fingerprint = mod.candidateFingerprint({ repo: root, rev: "WORKTREE", appId, ...(options.designRevisionsRoot ? { storeRoot: options.designRevisionsRoot } : {}) }); }
          catch (e) { skippedApp.push({ appId, reason: String((e as Error)?.message ?? e) }); continue; }
          records.push(...mod.evidenceFromRun({
            fingerprint, plan: plan.targets.filter((t) => t.appId === appId), coverage: run.coverage ?? [],
            problems: run.problems, advisories: run.advisories, checkerId: "polish", checkerVersion: CHECKER_VERSION,
            startedAt, completedAt: new Date().toISOString(),
          }));
        }
        if (records.length) mod.writeEvidenceRecords(options.evidenceLedgerFile, records);
        evidence = { written: records.length, ledger: options.evidenceLedgerFile, ...(skippedApp.length ? { skipped: skippedApp } : {}) };
      } catch (e) { evidence = { written: 0, error: String((e as Error)?.message ?? e) }; }
    }
    try {
      const file = join(root, POLISH_RECORD_FILE);
      mkdirSync(dirname(file), { recursive: true });
      // 不可复现的状态也要让出下一批名额；只有实拍路径才进入 result.shots。
      const scheduled = new Set((ran?.plannedShots ?? run.shots).map(s => basename(s)));
      const shotRotation = [...previousShots.filter(s => !scheduled.has(s)), ...scheduled].slice(-MAX_SHOT_HISTORY);
      writeFileSync(file, JSON.stringify({ version: 1, at: new Date().toISOString(), ...result, shotRotation, ...(evidence ? { evidence } : {}), problems: result.problems.slice(0, MAX_RECORDED), advisories: result.advisories.slice(0, MAX_RECORDED) }, null, 2));
    } catch { /* 记录写不进去不影响检查结果 */ }
    if (evidence) result.evidence = evidence;
    // 视觉基准：只在前台检查通过时比（没过的会被续发去修，画面还会变；后台补查只补证据）。
    if (options.baselines && !background && status === "passed" && run.shots.length) {
      try {
        const visual = await options.baselines({ shots: run.shots, routes, root, ...(meta?.platformSessionId ? { session: meta.platformSessionId } : {}), ...(meta?.turnNo ? { turnNo: meta.turnNo } : {}) });
        if (visual) result.visual = visual;
      } catch { /* 比对失败不影响检查结论 */ }
    }
    return result;
  };
}
