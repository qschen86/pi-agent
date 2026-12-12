import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { appendDesignDriftEvent, designDriftEvent, type DesignDriftChecker, type DesignDriftProblem } from "@pi-agent/runtime-sessions";

const execFileAsync = promisify(execFile);
/** 基线按应用独立（WP6）：每个登记应用一份，路径形如 apps/<appId>/.design/ratchet-baseline.json。 */
const BASELINE_RE = /^apps\/[^/]+\/\.design\/ratchet-baseline\.json$/;
const HOST_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

interface RatchetProblem { appId?: string; severity: "error" | "warning"; rule: string; message: string }
interface RatchetBaseline { files: Record<string, unknown>; problems?: RatchetProblem[] }
interface Ratchet {
  scanRepo(repo: string): unknown;
  readBaseline(repo: string, overrides?: Record<string, unknown>): RatchetBaseline | null;
  compare(current: unknown, baseline: unknown): { violations: Array<{ file: string; rule: string; key: string; lines: number[] }> };
  baselineFiles(repo: string): string[];
  RULES: Record<string, string>;
}

/** 注册表里各应用的工作区（appId → workspace）；读不到返回空表。 */
function workspacesOf(root: string): Map<string, string> {
  try {
    const raw = JSON.parse(readFileSync(join(root, "skills/platform/ui-design-refinement/targets.json"), "utf8")) as { targets?: Array<{ appId?: unknown; workspace?: unknown }> };
    return new Map((raw.targets ?? []).filter((t) => typeof t?.appId === "string" && typeof t?.workspace === "string").map((t) => [t.appId as string, String(t.workspace).replace(/\/+$/, "")]));
  } catch { return new Map(); }
}

/**
 * 设计漂移检查器：用宿主自己的 scripts/design-ratchet.mjs（不执行工作区里的脚本）扫工作区，对照基线，
 * 只返回本轮改过的文件里新增 / 恶化的违规。棘轮脚本或它的依赖（postcss）不在时返回 undefined，整套守护自动不启用。
 * 动态 import：发行打包不会把宿主脚本静态卷进来。
 *
 * WP6：基线改成每个应用一份，本轮改过哪份基线就取它的 HEAD 版本（模型不能靠自己改基线放行）；
 * 基线绑定的设计合同变了 / 读不出来时，返回一条 baseline-unavailable 问题而不是静默通过——
 * 「没查到」和「查过没有」必须能分清。
 */
export async function createDesignDriftChecker(hostRoot = HOST_ROOT): Promise<DesignDriftChecker | undefined> {
  let ratchet: Ratchet;
  try { ratchet = await import(pathToFileURL(join(hostRoot, "scripts/design-ratchet.mjs")).href) as Ratchet; } catch { return undefined; }
  return async (root, changed, meta) => {
    const touched = new Set(changed);
    // 本轮改过的基线文件以提交里的版本为准，避免「自己改基线给自己放行」
    const overrides: Record<string, unknown> = {};
    for (const file of touched) {
      if (!BASELINE_RE.test(file)) continue;
      try { overrides[file] = JSON.parse((await execFileAsync("git", ["-C", root, "show", `HEAD:${file}`], { maxBuffer: 16 * 1024 * 1024 })).stdout); } catch { /* 取不到提交版本就用工作区的 */ }
    }
    const baseline = ratchet.readBaseline(root, overrides);
    const violations = ratchet.compare(ratchet.scanRepo(root), baseline).violations
      .filter((v) => touched.has(v.file))
      .map((v): DesignDriftProblem => ({ file: v.file, rule: v.rule, key: v.key, lines: v.lines, hint: ratchet.RULES[v.rule] ?? "改用设计 token" }));
    // 基线不可用只算到本轮改过界面文件的应用头上：改家庭保单的会话不该因为主应用的基线被打回
    const workspaces = workspacesOf(root);
    const touchedApps = new Set(meta?.apps?.map((a) => a.appId) ?? []);
    for (const [appId, ws] of workspaces) if (changed.some((f) => f.startsWith(`${ws}/`))) touchedApps.add(appId);
    const blocking = (baseline?.problems ?? []).filter((p) => p.severity === "error" && (!p.appId || touchedApps.has(p.appId)));
    if (blocking.length) {
      const first = blocking[0]!;
      violations.unshift({
        file: `${(first.appId && workspaces.get(first.appId)) || `apps/${first.appId ?? "web"}`}/.design/ratchet-baseline.json`,
        rule: "baseline-unavailable",
        key: first.rule,
        lines: [],
        hint: `${first.message}。基线不可用不是样式问题：不要改基线放行，也不要声称已通过检查；把这一条报告给人，等合同重新基线（node scripts/design-baseline.mjs status）后再改样式。`,
      });
    }
    return violations;
  };
}

/**
 * 给检查器套一层统计（v4.25）：命中记 hit，补救链复查干净记 cleared，落在 <诊断目录>/design-drift/。
 * 只记账，不改判定；统计写不进去也不影响检查本身。
 */
export function withDesignDriftStats(checker: DesignDriftChecker, dir: string): DesignDriftChecker {
  return async (root, changed, meta) => {
    const problems = await checker(root, changed, meta);
    try {
      const event = designDriftEvent({ problems, changed, attempt: meta?.attempt ?? 0, ...(meta?.platformSessionId ? { session: meta.platformSessionId } : {}), ...(meta?.turnNo ? { turnNo: meta.turnNo } : {}) });
      if (event) appendDesignDriftEvent(dir, event);
    } catch { /* 统计失败不影响检查 */ }
    return problems;
  };
}
