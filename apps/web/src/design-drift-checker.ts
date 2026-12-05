import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { appendDesignDriftEvent, designDriftEvent, type DesignDriftChecker, type DesignDriftProblem } from "@pi-agent/runtime-sessions";

const execFileAsync = promisify(execFile);
const BASELINE_FILE = "apps/web/.design/ratchet-baseline.json";
const HOST_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

interface Ratchet {
  scanRepo(repo: string): unknown;
  readBaseline(repo: string): unknown;
  compare(current: unknown, baseline: unknown): { violations: Array<{ file: string; rule: string; key: string; lines: number[] }> };
  RULES: Record<string, string>;
}

/**
 * 设计漂移检查器：用宿主自己的 scripts/design-ratchet.mjs（不执行工作区里的脚本）扫工作区，对照基线，
 * 只返回本轮改过的文件里新增 / 恶化的违规。棘轮脚本或它的依赖（postcss）不在时返回 undefined，整套守护自动不启用。
 * 动态 import：发行打包不会把宿主脚本静态卷进来。
 */
export async function createDesignDriftChecker(hostRoot = HOST_ROOT): Promise<DesignDriftChecker | undefined> {
  let ratchet: Ratchet;
  try { ratchet = await import(pathToFileURL(join(hostRoot, "scripts/design-ratchet.mjs")).href) as Ratchet; } catch { return undefined; }
  return async (root, changed) => {
    const touched = new Set(changed);
    // 基线文件本轮被改过：以提交里的版本为准，模型不能靠自己改基线放行
    let baseline = ratchet.readBaseline(root);
    if (touched.has(BASELINE_FILE)) {
      try { baseline = JSON.parse((await execFileAsync("git", ["-C", root, "show", `HEAD:${BASELINE_FILE}`], { maxBuffer: 16 * 1024 * 1024 })).stdout); } catch { /* 取不到提交版本就用工作区的 */ }
    }
    const { violations } = ratchet.compare(ratchet.scanRepo(root), baseline);
    return violations.filter((v) => touched.has(v.file)).map((v): DesignDriftProblem => ({ file: v.file, rule: v.rule, key: v.key, lines: v.lines, hint: ratchet.RULES[v.rule] ?? "改用设计 token" }));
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
