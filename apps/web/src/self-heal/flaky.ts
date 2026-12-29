/**
 * 门禁 flaky 在自愈里的处理（docs/requirements/self-heal，用户确认的方案 A）：
 * - 隔离本身归门禁：照常跑、结果照常记录、红了不拦部署，14 天到期恢复拦截，连续 3 次红自动恢复阻塞；
 * - 自愈只做两件事：① 页面显示隔离状态（已隔离几个、什么时候到期、最近放行了什么）；
 *   ② 同一个测试文件近 14 天被隔离 ≥2 次 → 说明「放宽等待」只是拖延，生成一条「值得修」的结论（改测试里过紧的等待，属无感知小修）。
 * 数据来源：<guiRoot>/test-gates/quarantine.json + quarantine-log.jsonl（门禁在唯一的重型 gate 锁内写）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flakyKinds, flakyLabel, GATE_FLAKY_MIN_7D, GATE_FLAKY_WINDOW_DAYS, readQuarantine, readRedList } from "../error-stats/flaky.js";
import type { FingerprintStat } from "../error-stats/store.js";
import { beijingStamp } from "../platform-time.js";
import type { IntakeItem } from "./intake.js";
import type { FlakyStatus } from "./service.js";

/** 近这么多天被隔离几次，就认为「放宽等待」拖不过去，值得改测试。 */
export const FLAKY_REPEAT_WINDOW_DAYS = 14;
export const FLAKY_REPEAT_MIN = 2;
const DAY_MS = 86_400_000;

/** 近 N 天每个测试文件被隔离（action=add）的次数。 */
export function quarantineAdds(guiRoot: string, now: Date, windowDays = FLAKY_REPEAT_WINDOW_DAYS): Map<string, number> {
  const out = new Map<string, number>();
  let text = "";
  try { text = readFileSync(join(guiRoot, "test-gates", "quarantine-log.jsonl"), "utf8"); } catch { return out; }
  const since = now.getTime() - windowDays * DAY_MS;
  for (const line of text.split("\n")) {
    if (!line) continue;
    let e: { at?: string; action?: string; file?: string };
    try { e = JSON.parse(line); } catch { continue; }
    if (e.action !== "add" || !e.file || !(Date.parse(e.at ?? "") >= since)) continue;
    out.set(e.file, (out.get(e.file) ?? 0) + 1);
  }
  return out;
}

export function flakyStatus(guiRoot: string, now: Date): FlakyStatus {
  const q = readQuarantine(guiRoot, now.getTime());
  return {
    quarantined: q.entries.map((e) => ({ file: e.file, since: e.since, expiresAt: e.expiresAt, ...(e.count !== undefined ? { count: e.count } : {}), runs: e.runs, red: e.red })),
    released: q.released,
    redList: readRedList(guiRoot, now.getTime()),
    threshold: GATE_FLAKY_MIN_7D, windowDays: GATE_FLAKY_WINDOW_DAYS, max: 12, ttlDays: 14
  };
}

/** 门禁 flaky 的候选：只有「反复被隔离」才值得改测试，其余只进状态块。 */
export function flakyBoard(guiRoot: string, stats: Iterable<FingerprintStat>, now: Date): { status: FlakyStatus; items: IntakeItem[] } {
  const status = flakyStatus(guiRoot, now);
  const adds = quarantineAdds(guiRoot, now);
  const items: IntakeItem[] = [];
  for (const s of stats) {
    if (s.kind !== "flaky") continue;
    const file = s.fingerprint.slice("flaky|".length);
    const times = adds.get(file) ?? 0;
    if (times < FLAKY_REPEAT_MIN) continue;
    const kinds = flakyKinds(guiRoot, file, now.getTime() - FLAKY_REPEAT_WINDOW_DAYS * DAY_MS);
    const entry = status.quarantined.find((e) => e.file === file);
    const label = flakyLabel(file);
    items.push({
      board: "ci-deploy", source: "flaky", key: s.fingerprint, title: `自动检查不稳定（反复隔离）：${label}`.slice(0, 60),
      impact: { occurrences: times },
      verdict: "do", confidence: "medium",
      reason: `近 ${FLAKY_REPEAT_WINDOW_DAYS} 天被门禁自动隔离 ${times} 次，说明放宽等待时间只是拖延，得改测试本身`,
      plan: {
        title: `自动检查不稳定：${label}`.slice(0, 40),
        rootCause: `「${label}」对机器忙闲或等待时间太敏感，同一文件反复被隔离${kinds.timeout ? `（近 14 天等待超时 ${kinds.timeout} 次` : ""}${kinds.assertion ? `${kinds.timeout ? "，" : "（近 14 天"}断言没过 ${kinds.assertion} 次` : ""}${kinds.timeout || kinds.assertion ? "）" : ""}`,
        impact: "每次重跑拉长部署、拖慢排队中的其他部署；隔离期间如果这块真被改坏，要等夜间回归才发现",
        proposal: [
          `把这个测试里过紧的等待改成统一的上限（参考 ${file} 附近已有写法）`,
          "让检查等页面状态稳定后再判断，而不是固定 sleep",
          ...(kinds.timeout ? ["等待超时这类负载噪声，改成有事可等的条件等待"] : [])
        ],
        benefit: "同一文件不再反复被隔离，部署不被重复重跑拖慢",
        cost: "小：只改测试文件",
        risk: "改松后可能掩盖真实回归；夜间回归不受隔离影响，仍会拦",
        acceptance: [
          `连续 ${FLAKY_REPEAT_WINDOW_DAYS} 天没有「复跑才通过」的记录`,
          "隔离到期后不再被重新隔离",
          "夜间回归（--no-quarantine）连续通过"
        ]
      },
      analysis: [
        `测试文件：${file}`,
        `近 ${FLAKY_REPEAT_WINDOW_DAYS} 天被隔离 ${times} 次${entry ? `；当前隔离到 ${beijingStamp(Date.parse(entry.expiresAt))}（北京时间）` : "；当前不在隔离名单里"}`,
        kinds.lastError ? `最近一条失败：${kinds.lastError}` : "",
        "为什么进自愈：反复隔离说明「放宽等待」拖不过去，得改测试本身；隔离和夜间回归仍由门禁负责"
      ].filter(Boolean),
      refs: [{ type: "notice", label: `测试文件 ${file}` }]
    });
  }
  return { status, items };
}
