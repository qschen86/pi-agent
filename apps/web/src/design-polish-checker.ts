import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { designPolishFingerprint, designPolishLedgerEntries, keepPassedEntries, isPolishUiFile, POLISH_RECORD_FILE, MAX_POLISH_ROUTES, type DesignPolishChecker, type DesignPolishProblem, type DesignPolishResult } from "@pi-agent/runtime-sessions";

import { planPolishTargets, fileCoverage, GLOBAL_SAMPLE_ROUTES, type PolishTarget, type TargetResult } from "../../../scripts/design-polish-targets.mjs";

const execFileAsync = promisify(execFile);
const HOST_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PAGE_PROBE = "skills/platform/ui-design-refinement/scripts/lib/page-probe.mjs";
const MAX_RECORDED = 50;
/** 检查器规则版本：判定口径一变就升，旧证据会被发布门禁标成 stale-checker。 */
const CHECKER_VERSION = "1.0.0";

interface PolishRunner {
  runPolish(opts: { root: string; routes: string[]; targets: PolishTarget[]; timeoutMs?: number; hostRoot?: string }): Promise<{ status: "ok" | "skipped"; reason?: string; problems: DesignPolishProblem[]; advisories: DesignPolishProblem[]; shots: string[]; durationMs: number; coverage?: TargetResult[] }>;
}
interface PageProbe { enumerateRoutes(dir: string): string[] }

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
}

export async function createDesignPolishChecker(hostRoot = HOST_ROOT, timeoutMs = 90_000, ledgerFile?: string, options: PolishEvidenceOptions = {}): Promise<DesignPolishChecker | undefined> {
  let runner: PolishRunner, probe: PageProbe;
  try {
    runner = await import(pathToFileURL(join(hostRoot, "scripts/design-polish.mjs")).href) as PolishRunner;
    probe = await import(pathToFileURL(join(hostRoot, PAGE_PROBE)).href) as PageProbe;
    await import("playwright");
  } catch { return undefined; }
  return async (root, changed, meta): Promise<DesignPolishResult> => {
    let registered: Array<{ appId: string; workspace: string; themes?: string[] }> = [];
    try { registered = JSON.parse(readFileSync(join(hostRoot, "skills/platform/ui-design-refinement/targets.json"), "utf8")).targets; } catch { /* 未登记静态应用仍按目录定位 */ }
    const subRoutes: Record<string, string[]> = {};
    for (const path of changed) { const app = path.match(/^apps\/(?!web\/)([^/]+)\//)?.[1]; if (app) subRoutes[app] = probe.enumerateRoutes(join(root, "apps", app)); }
    const plan = planPolishTargets({ root, changed, routes: probe.enumerateRoutes(join(root, "apps/web/public")), targets: registered, subRoutes, maxRoutes: Math.max(MAX_POLISH_ROUTES, GLOBAL_SAMPLE_ROUTES.length) });
    const startedAt = new Date().toISOString();
    // 检查前取哈希，检查后变动的内容不能借用这次结果。
    const blobs: Array<{ path: string; blob: string }> = [];
    for (const path of changed) { try { blobs.push({ path, blob: (await git(root, ["hash-object", "--", path])).trim() }); } catch { /* 删除 */ } }
    const routes = plan.targets.map(t => t.appId === "heji-web" ? t.route : `${t.appId}:${t.route}`);
    const run = plan.targets.length ? await runner.runPolish({ root, routes, targets: plan.targets, timeoutMs, hostRoot }) : { status: "skipped" as const, reason: "无法完整覆盖改动页面", problems: [], advisories: [], shots: [], durationMs: 0, coverage: [] };
    const fileResults = plan.files.map(file => ({ path: file.path, targets: file.targets, ...fileCoverage(file, run.coverage ?? []) }));
    for (const file of fileResults) {
      const before = blobs.find(b => b.path === file.path);
      try { if (!before || before.blob !== (await git(root, ["hash-object", "--", file.path])).trim()) { file.status = "skipped"; file.reason = "检查期间文件内容发生变化，请重新检查"; } } catch { file.status = "skipped"; file.reason = "检查后无法读取文件"; }
    }
    const files = await uiFilesVsMain(root);
    const status: DesignPolishResult["status"] = fileResults.some(f => f.status === "failed") ? "failed" : fileResults.some(f => f.status !== "passed") ? "skipped" : "passed";
    const result: DesignPolishResult = {
      status, routes, fileResults, problems: run.problems, advisories: run.advisories, shots: run.shots.map((s) => relative(root, s)),
      ...(status === "skipped" ? { reason: fileResults.filter(f => f.status === "skipped").map(f => `${f.path}：${f.reason}`).join("；") } : {}), durationMs: run.durationMs,
      ...(files ? { files: files.map((f) => f.path), fingerprint: designPolishFingerprint(files) } : {})
    };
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
      writeFileSync(file, JSON.stringify({ version: 1, at: new Date().toISOString(), ...result, ...(evidence ? { evidence } : {}), problems: result.problems.slice(0, MAX_RECORDED), advisories: result.advisories.slice(0, MAX_RECORDED) }, null, 2));
    } catch { /* 记录写不进去不影响检查结果 */ }
    if (evidence) result.evidence = evidence;
    return result;
  };
}
