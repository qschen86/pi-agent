/**
 * 成绩单的「拦下 / 误拦」只读现有台账，不另建数据；读不到某个来源时给 null（页面写「暂无」），不拿别的数凑。
 *
 * | harness | 拦下 | 误拦 |
 * | 设计 | 部署前界面检查拦下（gate-runs status=block）+ 回合结束界面检查不通过（design-turns gate state=failed）+ 评审问题人判「去修」 | 评审问题人判「不是问题」 |
 * | 开发 | 部署门禁测试没过（when-idle/history.log 结果 failed:3） | 暂无 |
 * | 记忆 | 强约束检查打回（台账 check action=feedback / block） | 用户标「判错了」（mark fp=true） |
 * | 安全 | 暂无 | 暂无 |
 * 记忆的漏网另外加上台账里「有记忆仍被重提」（repeat）。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { HarnessId } from "./escapes.js";

export interface SourcePaths {
  /** <数据目录>/apps/deploy-ops/diagnostics */
  diagnosticsDir: string;
  /** 公共记忆根目录（下面有 ledger/YYYY-MM.jsonl） */
  memoryRoot: string;
  /** 部署守候的结果日志 ~/.pi-agent-gui/when-idle/history.log */
  deployHistoryFile: string;
}

export interface HarnessCounts { caught: number | null; falsePositive: number | null }
export interface MemoryRepeat { at: string; session: string; quote: string }
export interface WindowCounts { counts: Record<HarnessId, HarnessCounts>; repeats: MemoryRepeat[] }

const inWin = (iso: unknown, from: number, to: number): boolean => {
  const ms = typeof iso === "string" ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) && ms >= from && ms < to;
};

function readJsonl(file: string): Array<Record<string, unknown>> {
  if (!existsSync(file)) return [];
  const out: Array<Record<string, unknown>> = [];
  let text = "";
  try { text = readFileSync(file, "utf8"); } catch { return out; }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { const v = JSON.parse(line) as unknown; if (v && typeof v === "object" && !Array.isArray(v)) out.push(v as Record<string, unknown>); } catch { /* 坏行跳过 */ }
  }
  return out;
}

/** 窗口跨到的 UTC 日期 / 北京月份（文件按这两种切分）。 */
function keysBetween(from: number, to: number, keyOf: (ms: number) => string): string[] {
  const keys = new Set<string>();
  for (let t = from - 86_400_000; t < to + 86_400_000; t += 3_600_000 * 6) keys.add(keyOf(t));
  return [...keys];
}
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const beijingMonth = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 7);

export function readDesignCounts(diagnosticsDir: string, from: number, to: number): HarnessCounts {
  const polish = join(diagnosticsDir, "design-polish"), turnsDir = join(diagnosticsDir, "design-turns"), judgementsFile = join(diagnosticsDir, "design-review", "judgements.jsonl");
  const gateFile = join(polish, "gate-runs.jsonl");
  const haveTurns = existsSync(turnsDir);
  if (!existsSync(gateFile) && !haveTurns && !existsSync(judgementsFile)) return { caught: null, falsePositive: null };
  let caught = readJsonl(gateFile).filter((r) => r["status"] === "block" && inWin(r["at"], from, to)).length;
  if (haveTurns) for (const day of keysBetween(from, to, utcDay)) {
    caught += readJsonl(join(turnsDir, `${day}.jsonl`)).filter((r) => r["kind"] === "gate" && r["state"] === "failed" && inWin(r["at"], from, to)).length;
  }
  const judgements = readJsonl(judgementsFile).filter((r) => inWin(r["at"], from, to));
  caught += judgements.filter((r) => r["verdict"] === "fix").length;
  return { caught, falsePositive: existsSync(judgementsFile) ? judgements.filter((r) => r["verdict"] === "not-issue").length : null };
}

/** history.log：`本机时间 \t 短 sha \t 结果 \t …`；failed:3 = 部署门禁测试没过（合并冲突、取消等不算拦下缺陷）。 */
export function readDevCounts(deployHistoryFile: string, from: number, to: number): HarnessCounts {
  if (!existsSync(deployHistoryFile)) return { caught: null, falsePositive: null };
  let text = "";
  try { text = readFileSync(deployHistoryFile, "utf8"); } catch { return { caught: null, falsePositive: null }; }
  let caught = 0;
  for (const line of text.split("\n")) {
    const [at = "", , outcome = ""] = line.split("\t");
    if (outcome !== "failed:3") continue;
    const ms = Date.parse(at.replace(" ", "T"));
    if (Number.isFinite(ms) && ms >= from && ms < to) caught++;
  }
  return { caught, falsePositive: null };
}

export function readMemoryCounts(memoryRoot: string, from: number, to: number): { counts: HarnessCounts; repeats: MemoryRepeat[] } {
  const dir = join(memoryRoot, "ledger");
  if (!existsSync(dir)) return { counts: { caught: null, falsePositive: null }, repeats: [] };
  const months = new Set(keysBetween(from, to, beijingMonth));
  let caught = 0, falsePositive = 0; const repeats: MemoryRepeat[] = [];
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f) && months.has(f.slice(0, 7))); } catch { /* 读不了按空 */ }
  for (const f of files) for (const r of readJsonl(join(dir, f))) {
    if (!inWin(r["at"], from, to)) continue;
    if (r["t"] === "check" && (r["action"] === "feedback" || r["action"] === "block")) caught++;
    else if (r["t"] === "mark" && r["fp"] === true) falsePositive++;
    else if (r["t"] === "repeat" && typeof r["s"] === "string") repeats.push({ at: String(r["saidAt"] ?? r["at"]), session: r["s"], quote: String(r["quote"] ?? "") });
  }
  return { counts: { caught, falsePositive }, repeats };
}

export function readWindowCounts(paths: SourcePaths, from: number, to: number): WindowCounts {
  const memory = readMemoryCounts(paths.memoryRoot, from, to);
  return {
    counts: {
      design: readDesignCounts(paths.diagnosticsDir, from, to),
      dev: readDevCounts(paths.deployHistoryFile, from, to),
      memory: memory.counts,
      security: { caught: null, falsePositive: null }
    },
    repeats: memory.repeats
  };
}
