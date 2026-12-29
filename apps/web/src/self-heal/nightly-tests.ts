/**
 * 每晚全部测试 → 自愈候选（docs/requirements/self-heal「修完之后的闭环」第 1 项）。
 *
 * 原来的做法：脚本每晚投一条「全部测试失败」，去重键带日期，于是每晚都是「第 1 次」，
 * 收益永远算不过门槛，同一个测试文件连红两周也没人修。
 *
 * 现在：服务端直接读每晚的结果文件（`<guiRoot>/test-gates/nightly/<日期>-<提交>-<尝试>/result.json`），
 * 按**测试文件**数「到最近一晚为止连红了几晚」，连红 ≥ NIGHTLY_MIN_STREAK 晚才出候选，
 * 去重键是 `nightly-test|<文件>`（不带日期），次数 = 连红晚数。不用改控制目录里的脚本副本。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { boardOfTask } from "./boards.js";
import type { IntakeItem } from "./intake.js";

/** 连红几晚才值得开修复：一晚可能只是偶发。 */
export const NIGHTLY_MIN_STREAK = 2;
/** 最近一晚的结果超过这么久就当过期数据，不出候选（脚本停了 / 换机器）。 */
export const NIGHTLY_FRESH_MS = 3 * 86_400_000;
/** 主线测试连红的单次损耗：部署门禁会按「线上同样红」放行，这个文件里新的回归就拦不住了。 */
export const NIGHTLY_LOSS = { lossTier: 3 as const, reason: "主线上的测试连红，部署门禁按「线上同样红」放行，这个文件里新出的回归拦不住" };

export const nightlyTestKey = (file: string): string => `nightly-test|${file}`;
export const isNightlyTestKey = (key: string): boolean => key.startsWith("nightly-test|");

/** 一晚的结果。known=false：这一晚没跑出文件级结果（脚本自己挂了），既不算红也不算绿。 */
export interface NightlyNight {
  date: string;
  sha?: string;
  finishedAt?: string;
  ok: boolean;
  known: boolean;
  /** 「文件 > 用例」。整晚通过（ok）时这里列的是首跑失败、复跑通过的用例，不算红 */
  failing: string[];
}

const fileOf = (failing: string): string => failing.split(" > ")[0]!.trim();

/** 读最近若干晚的结果，按日期从新到旧；同一天多次尝试（不同提交）取结束时间最晚的一次。 */
export function readNightlyNights(dir: string, limit = 21): NightlyNight[] {
  if (!dir || !existsSync(dir)) return [];
  const byDate = new Map<string, NightlyNight>();
  for (const name of readdirSync(dir)) {
    const m = /^(\d{4}-\d{2}-\d{2})-([0-9a-f]{7,40}|unknown)(?:-\d{13}-[A-Za-z0-9]{6})?$/.exec(name);
    if (!m) continue;
    let raw: Record<string, unknown>;
    try { raw = JSON.parse(readFileSync(join(dir, name, "result.json"), "utf8")) as Record<string, unknown>; } catch { continue; }
    // 执行环境、证据或类型检查异常不生成测试文件缺陷。兼容没有分类的旧结果。
    const fileFailure = !raw["failureKind"] || raw["failureKind"] === "test";
    const failing = fileFailure && Array.isArray(raw["failing"]) ? raw["failing"].filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
    const ok = raw["ok"] === true;
    const night: NightlyNight = {
      date: m[1]!, ...(m[2] === "unknown" ? {} : { sha: m[2]! }), ok,
      ...(typeof raw["finishedAt"] === "string" ? { finishedAt: raw["finishedAt"] } : {}),
      // 通过了，或者失败且说得出哪些用例红：才算「有文件级结果」
      known: ok || failing.length > 0,
      failing
    };
    const prev = byDate.get(night.date);
    if (!prev || (night.finishedAt ?? "") >= (prev.finishedAt ?? "")) byDate.set(night.date, night);
  }
  return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}

export interface RedStreak { file: string; streak: number; tests: string[]; firstRed: NightlyNight; lastRed: NightlyNight }

/**
 * 每个文件到最近一晚为止连红几晚。没有文件级结果的晚上跳过（不打断也不计数）；
 * 最近一个有结果的晚上是绿的，这个文件就不算在连红里。
 */
export function redStreaks(nights: NightlyNight[]): RedStreak[] {
  const known = nights.filter((n) => n.known).sort((a, b) => b.date.localeCompare(a.date));
  const latest = known[0];
  if (!latest || latest.ok) return [];
  const out: RedStreak[] = [];
  for (const file of new Set(latest.failing.map(fileOf))) {
    let streak = 0, first = latest;
    for (const n of known) {
      // 整晚通过的那次里列出的失败用例是「首跑失败、复跑通过」的，不算红
      if (n.ok || !n.failing.some((x) => fileOf(x) === file)) break;
      streak++; first = n;
    }
    out.push({ file, streak, tests: latest.failing.filter((x) => fileOf(x) === file).map((x) => x.slice(file.length).replace(/^\s*>\s*/, "")), firstRed: first, lastRed: latest });
  }
  return out.sort((a, b) => b.streak - a.streak || a.file.localeCompare(b.file));
}

const atOf = (n: NightlyNight): string => n.finishedAt ?? `${n.date}T00:00:00.000Z`;

/** 连红够晚数的文件 → 自愈候选（一文件一条）。 */
export function nightlyTestItems(nights: NightlyNight[], now: Date, minStreak = NIGHTLY_MIN_STREAK): IntakeItem[] {
  const latest = nights.find((n) => n.known);
  if (!latest || now.getTime() - Date.parse(atOf(latest)) > NIGHTLY_FRESH_MS) return [];
  return redStreaks(nights).filter((s) => s.streak >= minStreak).map((s): IntakeItem => {
    const name = s.file.split("/").pop() ?? s.file;
    const tests = s.tests.filter(Boolean);
    return {
      board: boardOfTask("nightly-regression"), source: "task", key: nightlyTestKey(s.file),
      title: `每晚全部测试连红 ${s.streak} 晚：${name}`.slice(0, 60),
      impact: { occurrences: s.streak, firstSeen: atOf(s.firstRed), lastSeen: atOf(s.lastRed) },
      verdict: "do", confidence: "high",
      reason: `${s.file} 从 ${s.firstRed.date} 起连续 ${s.streak} 晚在全部测试里失败`,
      plan: {
        title: `修复连红的测试 ${name}`,
        rootCause: "未核实：先在主线上单独跑这个文件复现，分清是被测代码坏了、测试写得不稳，还是环境依赖",
        impact: "主线测试连红期间，部署门禁按「线上同样红」放行，这个文件里新出的回归拦不住",
        proposal: [`单独运行 ${s.file} 复现失败`, "定位是代码回归还是测试本身的问题，修掉根因"],
        benefit: "全部测试恢复为绿，门禁重新拦得住这部分回归",
        cost: "小到中：通常只涉及这个测试文件和它对应的实现",
        risk: "只允许修根因；不得跳过、删除、隔离这条测试或放宽断言",
        acceptance: [`${s.file} 单独运行通过`, "没有跳过、删除或隔离任何测试"]
      },
      analysis: [
        `测试文件：${s.file}`,
        `连红：${s.firstRed.date} → ${s.lastRed.date}，共 ${s.streak} 晚（最近一晚提交 ${s.lastRed.sha ?? "未知"}）`,
        ...(tests.length ? [`失败用例：${tests.slice(0, 8).join("；")}${tests.length > 8 ? `（另有 ${tests.length - 8} 条）` : ""}`] : [])
      ],
      presetLoss: NIGHTLY_LOSS
    };
  });
}

/** 这条投递是不是脚本每晚投的那条「全部测试失败」汇总（文件级候选出来后由它们取代）。 */
export const isNightlyRunFailedInbound = (taskId: string, key: string): boolean =>
  taskId === "nightly-regression" && key.startsWith("nightly-regression:run-failed:");
