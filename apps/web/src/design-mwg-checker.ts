import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { DesignLegacyChecker, DesignLegacyFinding, DesignLegacyResult } from "@pi-agent/runtime-sessions";

const execFileAsync = promisify(execFile);
const HOST_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
/** 每个登记应用一份过时写法基线；本轮改过的基线取 HEAD 版本（模型不能靠改基线让提醒消失）。 */
const BASELINE_RE = /(?:^|\/)\.design\/mwg-legacy-baseline\.json$/;

export interface MwgStatus { available: boolean; locked: string; version?: string; license?: string; skillVersion?: string; guides?: number; categories?: number; reason?: string; telemetry: "off" }
interface MwgLib {
  checkChanged(repoRoot: string, changed: readonly string[], opts?: { overrides?: Record<string, unknown> }): { ok: true; findings: DesignLegacyFinding[]; scanned: number; notes?: string[] } | { ok: false; reason: string };
  mwgStatus(opts?: { hostRoot?: string }): MwgStatus;
  locateMwg(opts?: { hostRoot?: string }): { available: boolean; reason?: string };
  readRegistryApps(repoRoot: string): Array<{ appId: string; name?: string; workspace: string; mode?: string }>;
  readBaseline(repoRoot: string, app: { workspace: string }): { exists: boolean; files: Record<string, Record<string, number>>; tool?: { version?: string } | null; error?: string };
}

async function loadLib(hostRoot: string): Promise<MwgLib | undefined> {
  try { return await import(pathToFileURL(join(hostRoot, "scripts/lib/mwg.mjs")).href) as MwgLib; } catch { return undefined; }
}

/**
 * 现代网页写法扫描器（Design Harness 升级 V2.0 · WP4）：用宿主自己的 scripts/lib/mwg.mjs 与宿主锁定版本的 modern-web-guidance，
 * 只回本轮改过的界面文件里比基线多出来的过时写法。脚本本身不在（发行包裁掉）时返回 undefined，整套不启用；
 * 脚本在但上游包没装 / 版本不符时照样返回检查器，由它报「不可用」——让会话里看得到，而不是默默不查。
 */
export async function createDesignMwgChecker(hostRoot = HOST_ROOT): Promise<DesignLegacyChecker | undefined> {
  const lib = await loadLib(hostRoot);
  if (!lib) return undefined;
  return async (root, changed) => {
    const overrides: Record<string, unknown> = {};
    for (const file of changed) {
      if (!BASELINE_RE.test(file)) continue;
      try { overrides[file] = JSON.parse((await execFileAsync("git", ["-C", root, "show", `HEAD:${file}`], { maxBuffer: 16 * 1024 * 1024 })).stdout); } catch { /* 没提交过就用工作区的 */ }
    }
    // 基线文件不是界面文件，不在 changed 里：工作区里被改过的基线同样以 HEAD 为准
    try {
      const dirty = (await execFileAsync("git", ["-C", root, "diff", "--name-only", "HEAD", "--", "*.design/mwg-legacy-baseline.json"], { maxBuffer: 4 * 1024 * 1024 })).stdout.split("\n").filter((f) => BASELINE_RE.test(f));
      for (const file of dirty) {
        if (Object.hasOwn(overrides, file)) continue;
        try { overrides[file] = JSON.parse((await execFileAsync("git", ["-C", root, "show", `HEAD:${file}`], { maxBuffer: 16 * 1024 * 1024 })).stdout); } catch { overrides[file] = null; }
      }
    } catch { /* 不是 git 工作区：用工作区里的基线 */ }
    return lib.checkChanged(root, changed, { overrides });
  };
}

/** 只记账：每次回合检查记一行（扫了几个文件、多出几处、按指南分布；没扫成记原因），落在 <诊断目录>/design-mwg/<日期>.jsonl。 */
export function withDesignMwgStats(checker: DesignLegacyChecker, dir: string): DesignLegacyChecker {
  return async (root, changed, meta) => {
    const result: DesignLegacyResult = await checker(root, changed, meta);
    try {
      const now = new Date();
      const guides: Record<string, number> = {};
      if (result.ok) for (const f of result.findings) guides[f.guideId] = (guides[f.guideId] ?? 0) + 1;
      const event = {
        at: now.toISOString(),
        ...(meta?.platformSessionId ? { session: meta.platformSessionId } : {}),
        ...(meta?.turnNo ? { turnNo: meta.turnNo } : {}),
        ...(result.ok ? { scanned: result.scanned, found: result.findings.length, guides } : { unavailable: result.reason.slice(0, 200) }),
      };
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, `${now.toISOString().slice(0, 10)}.jsonl`), JSON.stringify(event) + "\n");
    } catch { /* 统计失败不影响检查 */ }
    return result;
  };
}

export interface MwgActivity { days: number; scans: number; found: number; unavailable: number; topGuides: Array<{ id: string; count: number }> }

/** 近 N 天回合检查的汇总（设计 harness 页面用）。读不到就是 0，不抛。 */
export function summarizeMwgActivity(dir: string, days = 14, now = new Date()): MwgActivity {
  const out: MwgActivity = { days, scans: 0, found: 0, unavailable: 0, topGuides: [] };
  if (!existsSync(dir)) return out;
  const since = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const guides = new Map<string, number>();
  for (const name of readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n) && n.slice(0, 10) >= since)) {
    for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as { found?: number; unavailable?: string; guides?: Record<string, number> };
        out.scans += 1;
        if (e.unavailable) { out.unavailable += 1; continue; }
        out.found += Number(e.found) || 0;
        for (const [id, n] of Object.entries(e.guides ?? {})) guides.set(id, (guides.get(id) ?? 0) + (Number(n) || 0));
      } catch { /* 坏行跳过 */ }
    }
  }
  out.topGuides = [...guides].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([id, count]) => ({ id, count }));
  return out;
}

/** 设计 harness 页面看的状态：宿主脚本都不在时明确报不可用。 */
export async function designMwgStatus(hostRoot = HOST_ROOT): Promise<MwgStatus> {
  const lib = await loadLib(hostRoot);
  if (!lib) return { available: false, locked: "", reason: "宿主缺少 scripts/lib/mwg.mjs（发行包未带设计治理脚本）", telemetry: "off" };
  try { return lib.mwgStatus({ hostRoot }); } catch (e) { return { available: false, locked: "", reason: (e as Error).message, telemetry: "off" }; }
}

export interface MwgBaselineRow { appId: string; name?: string; total: number | null; toolVersion?: string; error?: string }
export interface MwgOverview { status: MwgStatus; activity: MwgActivity; baselines: MwgBaselineRow[] }

/** 设计 harness 页面一次取齐：工具状态、各应用存量基线、近 14 天回合检查。 */
export async function designMwgOverview(repoRoot: string, statsDir: string | null, hostRoot = HOST_ROOT): Promise<MwgOverview> {
  const status = await designMwgStatus(hostRoot);
  const activity = statsDir ? summarizeMwgActivity(statsDir) : { days: 14, scans: 0, found: 0, unavailable: 0, topGuides: [] };
  const lib = await loadLib(hostRoot);
  const baselines: MwgBaselineRow[] = [];
  if (lib) {
    for (const app of lib.readRegistryApps(repoRoot).filter((a) => a.mode !== "off")) {
      const b = lib.readBaseline(repoRoot, app);
      const total = b.exists && !b.error ? Object.values(b.files).reduce((n, rules) => n + Object.values(rules).reduce((x, y) => x + (Number(y) || 0), 0), 0) : null;
      baselines.push({ appId: app.appId, ...(app.name ? { name: app.name } : {}), total, ...(b.tool?.version ? { toolVersion: b.tool.version } : {}), ...(b.error ? { error: b.error } : !b.exists ? { error: "还没有基线" } : {}) });
    }
  }
  return { status, activity, baselines };
}
