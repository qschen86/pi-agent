/**
 * 上下文缓存监控的证据包 + 自愈入口：
 * - 不再建待办：告警落成证据包（结构化 JSON，只读 HTTP 接口可查），由报错夜检取走分析、出结论；
 * - 按运行时、模型、异常类型与变化字段类别跨版本去重：同一根因只追加样本、更新证据包，绝不产生告警风暴；
 * - 人的决策（批准修复 / 不修复 / 以后忽略这类）在自愈里做。
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CacheAlertEvent, CacheAlertReason, CacheMonitorSample, RuntimeKind } from "@pi-agent/runtime-sessions";
import { cacheAlertKey, cacheAlertReason, cacheReuseLoss, RUNTIME_LABEL } from "@pi-agent/runtime-sessions";
import type { IntakeItem } from "./self-heal/intake.js";
import { ROI_RECHECK_MS } from "./self-heal/roi.js";

const REASON_TITLE: Record<CacheAlertReason, string> = {
  "prefix-drift": "同版本内前缀/MCP 参数漂移",
  "severe-drop": "热续聊首调缓存严重跌穿",
  "degraded-streak": "近 5 次首调缓存命中率累计低于基线"
};

export interface CacheAlertIndexEntry {
  alertId: string;
  dedupKey: string;
  count: number;
  firstAt: string;
  lastAt: string;
}

export interface CacheAlertBundle {
  schema: 1;
  alertId: string;
  dedupKey: string;
  reason: CacheAlertReason;
  reasonLabel: string;
  runtimeKind: RuntimeKind;
  runtimeLabel: string;
  model: string;
  platformSha: string;
  cliVersion: string;
  expectedMinHitRate: number;
  warmWindowMs: number;
  windowSize?: number;
  windowCount?: number;
  windowAnomalyCount?: number;
  count: number;
  firstAt: string;
  lastAt: string;
  prefixChangedFields: string[];
  recentCommits: string[];
  samples: CacheMonitorSample[];
  /** 近一个复评周期的触发时间。完整窗口仅供定位，包含的正常轮次不计入频次。 */
  triggerTimes?: string[];
  /** 只记录触发轮涉及的版本，滑窗里的正常样本不算。 */
  versions?: Array<{ platformSha: string; cliVersion: string }>;
  /** 旧版以平台和 CLI 版本为键，用于复用存量人工决定与屏蔽规则。 */
  legacyKeys?: string[];
}

interface IndexFile {
  version: 1;
  byKey: Record<string, CacheAlertIndexEntry>;
}

const ALERT_ID_RE = /^ca-[0-9a-f-]{8,40}$/;

function fmtPct(r: number): string {
  return `${(r * 100).toFixed(1)}%`;
}

function fmtGap(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m} 分 ${rem} 秒` : `${m} 分钟`;
}

function fmtTokens(n: number): string {
  if (n >= 10_000) return `${(n / 10_000).toFixed(1).replace(/\.0$/, "")} 万`;
  return String(Math.round(n));
}

function readRecentCommits(repoRoot: string | undefined): string[] {
  if (!repoRoot) return [];
  try {
    return execFileSync("git", ["-C", repoRoot, "log", "-n", "5", "--oneline"], { encoding: "utf8", timeout: 3000 })
      .trim().split("\n").filter(Boolean);
  } catch { return []; }
}

/** 证据包 → 自愈的结论候选（每轮夜检重新取值，样本和次数都是最新的）。 */
export function cacheAlertItem(bundle: CacheAlertBundle): IntakeItem {
  const latest = bundle.samples.at(-1)!;
  const hitStr = fmtPct(latest.hitRate);
  const baseStr = fmtPct(bundle.expectedMinHitRate);
  const versions = (bundle.versions ?? [bundle]).map(v => `${v.platformSha.slice(0, 12)} / CLI ${v.cliVersion}`);
  const prefixLine = bundle.prefixChangedFields.length
    ? `前缀指纹：同版本内发生漂移（${bundle.prefixChangedFields.join("；")}）`
    : "前缀指纹：平台侧系统提示与 MCP 传参哈希未变（需排查上游 CLI / 服务端 / 隐式配置变化）";
  const recentLines = bundle.samples.slice(-5).reverse().map((s) =>
    `- ${s.at.slice(0, 19).replace("T", " ")}Z · 会话 ${s.platformSessionId}${s.sessionTitle ? `（${s.sessionTitle}）` : ""} 第 ${s.turnNo} 轮 · 空闲 ${fmtGap(s.idleMs)} · 上轮 ${fmtTokens(s.prevContextTokens)} → 首调命中 ${fmtPct(s.hitRate)}（估计旧上下文未复用 ${fmtTokens(cacheReuseLoss(s))} tokens，来源 ${s.source}，平台 ${s.platformSha.slice(0, 12)} / CLI ${s.cliVersion}）`
  );
  // 运行时窗口用于触发，其他模型和过期样本不能抬高这一组的修复收益。
  const drops = bundle.samples.slice(-(bundle.windowCount ?? 1))
    .filter(s => s.model === bundle.model && s.hitRate < s.expectedMinHitRate).length;
  const windowLine = bundle.windowSize && bundle.windowAnomalyCount !== undefined
    ? `滑动窗口：近 ${bundle.windowCount ?? bundle.windowSize} 次（周期 ${bundle.windowSize} 次）中累计 ${bundle.windowAnomalyCount} 次低于基线 ${baseStr}`
    : "";
  const title = `缓存监控：${bundle.runtimeLabel} ${REASON_TITLE[bundle.reason]}（首调 ${hitStr}，基线 ${baseStr}）`;
  return {
    board: "runtime", source: "cache", key: `cache:${bundle.dedupKey}`, title: title.slice(0, 60),
    ...(bundle.legacyKeys?.length ? { members: bundle.legacyKeys.map(k => `cache:${k}`) } : {}),
    impact: { occurrences: Math.max(bundle.count, Math.min(drops, bundle.windowAnomalyCount ?? 0)), firstSeen: bundle.firstAt, lastSeen: bundle.lastAt },
    verdict: "do", confidence: bundle.reason === "degraded-streak" ? "medium" : "high",
    reason: `${bundle.runtimeLabel}（${bundle.model}）在 ${Math.round(bundle.warmWindowMs / 60_000)} 分钟热窗内续聊，跨回合首调命中率为 ${hitStr}（基线 ${baseStr}）${windowLine ? `，${windowLine}` : ""}，近 14 天累计触发 ${bundle.count} 次。${prefixLine}`,
    plan: {
      title: title.slice(0, 40),
      rootCause: bundle.prefixChangedFields.length
        ? `同版本内前缀 / MCP 传参漂移：${bundle.prefixChangedFields.join("、")}`
        : "平台前缀哈希没变，需要排查上游 CLI / 服务端 / 隐式配置：为什么同样的上下文不再命中缓存",
      impact: `最近一次首调估计有 ${fmtTokens(cacheReuseLoss(latest))} tokens 旧上下文未复用，累计触发 ${bundle.count} 次。请核实实际费用或延迟影响`,
      proposal: [
        "读证据包，对比前后轮的提示词前缀与 MCP 传参，定位是哪一段变化让缓存失效",
        "把变化点修掉（或把易变内容移到稳定前缀之后），保证同版本内前缀哈希稳定",
        "补一条回归：同版本热续聊首调命中率不低于基线"
      ],
      benefit: `减少重复处理旧上下文，热续聊首调命中率保持在基线 ${baseStr} 以上`,
      cost: "未评估",
      risk: "改提示词结构可能影响模型行为，需要门禁回归确认",
      acceptance: [
        `定位 ${bundle.runtimeLabel} 热续聊首调缓存未命中的根因`,
        `修复后新开会话跨回合首调命中率恢复至基线 ${baseStr} 以上，并补齐回归测试`
      ]
    },
    analysis: [
      `运行时：${bundle.runtimeLabel}（${bundle.model}）；触发版本 ${versions.join("、")}`,
      ...(windowLine ? [windowLine] : []),
      prefixLine,
      "最近首调样本（含窗口内正常轮次）：", ...recentLines,
      ...(bundle.recentCommits.length ? ["近期提交：", ...bundle.recentCommits.map((c) => `- ${c}`)] : []),
      `证据文件：cache-alerts/${bundle.alertId}.json`
    ],
    refs: [{ type: "notice", label: `缓存证据包 ${bundle.alertId}`, href: `/api/diagnostics/cache-alerts/${bundle.alertId}` }]
  };
}

export interface CacheAlertServiceOptions {
  dir: string;
  repoRoot?: string;
  isServing?: () => Promise<boolean>;
  onTriggered?: (info: { alertId: string; dedupKey: string; updated: boolean; bundle: CacheAlertBundle }) => void;
  log?: (message: string) => void;
}

export class CacheAlertService {
  private readonly dir: string;
  private readonly indexPath: string;
  private index: IndexFile;
  private onTriggered?: CacheAlertServiceOptions["onTriggered"];

  constructor(private readonly opts: CacheAlertServiceOptions) {
    this.dir = join(opts.dir, "cache-alerts");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.indexPath = join(this.dir, "index.json");
    this.index = this.loadIndex();
    this.onTriggered = opts.onTriggered;
  }

  setOnTriggered(fn: CacheAlertServiceOptions["onTriggered"]): void {
    this.onTriggered = fn;
  }

  handle(event: CacheAlertEvent): Promise<{ alertId: string; dedupKey: string; updated: boolean } | undefined> {
    return this.handleAsync(event).catch((e) => {
      this.opts.log?.(`缓存异常证据包写入失败：${(e as Error).message}`);
      return undefined;
    });
  }

  /** v1 旧包混有达标漂移和窗口上下文，只能确认最后一次触发，不能把历史总数当作有效异常数。 */
  private readonly aliases = new Map<string, string[]>();
  private legacy?: Map<string, CacheAlertBundle>;
  private legacyGroups(): Map<string, CacheAlertBundle> {
    if (this.legacy) return this.legacy;
    const groups = new Map<string, CacheAlertBundle>();
    for (const entry of Object.values(this.index.byKey)) {
      if (isStableKey(entry.dedupKey)) continue;
      const bundle = this.readBundle(entry.alertId);
      const sample = bundle?.samples?.at(-1);
      if (!bundle || !sample || sample.at !== bundle.lastAt || !Array.isArray(sample.prefixChangedFields)) continue;
      const key = cacheAlertKey(sample, bundle.reason);
      // 即使旧样本只值得统计，用户当时作出的屏蔽、拒绝等决定也照常生效。
      const aliases = this.aliases.get(key) ?? [];
      aliases.push(entry.dedupKey);
      this.aliases.set(key, aliases);
      if (!eligible(bundle.reason, sample, bundle.windowAnomalyCount)) continue;
      const prev = groups.get(key);
      if (prev?.samples.some(s => sameTurn(s, sample))) continue;
      const latest = prev && prev.lastAt > bundle.lastAt ? prev : bundle;
      const samples = dedupSamples([...(prev?.samples ?? []), sample]);
      groups.set(key, {
        ...latest, dedupKey: key, ...addTrigger(prev, sample.at),
        samples: samples.slice(-10), versions: recentVersions(samples), legacyKeys: aliases
      });
    }
    this.legacy = groups;
    return groups;
  }

  private async handleAsync(event: CacheAlertEvent): Promise<{ alertId: string; dedupKey: string; updated: boolean } | undefined> {
    const { sample, reason } = event;
    if (!eligible(reason, sample, event.windowAnomalyCount)) return;
    if (this.opts.isServing && !(await this.opts.isServing())) return;
    const dedupKey = cacheAlertKey(sample, reason);
    const legacy = this.legacyGroups();
    const entry = this.index.byKey[dedupKey];
    const prev = entry ? this.readBundle(entry.alertId) ?? undefined : legacy.get(dedupKey);
    // 旧证据文件保持只读。重放同一轮不能再涨次数、回调或让触发时刻倒退。
    if (prev && (sample.at < prev.lastAt || prev.samples.some(s => sameTurn(s, sample)))) return;
    const alertId = entry?.alertId ?? `ca-${randomUUID().slice(0, 12)}`;
    const samples = dedupSamples([...(prev?.samples ?? []), ...event.recentSamples.filter(s => s.at <= sample.at), sample]).slice(-10);
    const bundle: CacheAlertBundle = {
      schema: 1, alertId, dedupKey, reason, reasonLabel: REASON_TITLE[reason],
      runtimeKind: sample.runtimeKind, runtimeLabel: RUNTIME_LABEL[sample.runtimeKind], model: sample.model,
      platformSha: sample.platformSha, cliVersion: sample.cliVersion,
      expectedMinHitRate: sample.expectedMinHitRate, warmWindowMs: sample.warmWindowMs,
      ...(event.windowSize !== undefined ? { windowSize: event.windowSize } : {}),
      ...(event.windowCount !== undefined ? { windowCount: event.windowCount } : {}),
      ...(event.windowAnomalyCount !== undefined ? { windowAnomalyCount: event.windowAnomalyCount } : {}),
      ...addTrigger(prev, sample.at),
      prefixChangedFields: [...new Set([...(prev?.prefixChangedFields ?? []), ...sample.prefixChangedFields])].slice(-10),
      recentCommits: prev?.platformSha === sample.platformSha ? prev.recentCommits : readRecentCommits(this.opts.repoRoot),
      versions: recentVersions([...(prev?.versions ?? []), sample]),
      ...(this.aliases.has(dedupKey) ? { legacyKeys: this.aliases.get(dedupKey)! } : {}),
      samples
    };
    this.writeJson(this.bundlePath(alertId), bundle);
    this.index.byKey[dedupKey] = { alertId, dedupKey, count: bundle.count, firstAt: bundle.firstAt, lastAt: bundle.lastAt };
    this.saveIndex();
    const result = { alertId, dedupKey, updated: !!entry };
    try { this.onTriggered?.({ ...result, bundle }); } catch { /* 回调失败不影响落盘 */ }
    return result;
  }

  /** 即时检测和夜检共享候选。新证据包已吸收历史组，不再重复计入旧包。 */
  intakeItems(now?: Date): IntakeItem[] {
    const groups = new Map(this.legacyGroups());
    for (const entry of Object.values(this.index.byKey)) {
      if (!isStableKey(entry.dedupKey)) continue;
      const bundle = this.readBundle(entry.alertId);
      const sample = bundle?.samples?.at(-1);
      if (bundle && sample && sample.at === bundle.lastAt && eligible(bundle.reason, sample, bundle.windowAnomalyCount)) {
        groups.set(entry.dedupKey, bundle);
      }
    }
    const items: IntakeItem[] = [];
    for (const bundle of groups.values()) {
      const cutoff = (now?.getTime() ?? Date.parse(bundle.lastAt)) - ROI_RECHECK_MS;
      const recent = (bundle.triggerTimes ?? [bundle.lastAt]).filter(at => Date.parse(at) > cutoff);
      if (!recent.length) continue;
      const samples = bundle.samples.filter(s => Date.parse(s.at) > cutoff);
      if (samples.length) items.push(cacheAlertItem({ ...bundle, samples, firstAt: recent[0]!, count: recent.length }));
    }
    return items;
  }

  readBundle(alertId: string): CacheAlertBundle | null {
    if (!ALERT_ID_RE.test(alertId)) return null;
    const p = this.bundlePath(alertId);
    if (!existsSync(p)) return null;
    try { return JSON.parse(readFileSync(p, "utf8")) as CacheAlertBundle; }
    catch { return null; }
  }

  private bundlePath(alertId: string): string {
    return join(this.dir, `${alertId}.json`);
  }

  private loadIndex(): IndexFile {
    if (!existsSync(this.indexPath)) return { version: 1, byKey: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.indexPath, "utf8")) as Partial<IndexFile>;
      return { version: 1, byKey: parsed.byKey && typeof parsed.byKey === "object" ? parsed.byKey : {} };
    } catch { return { version: 1, byKey: {} }; }
  }

  private saveIndex(): void {
    this.writeJson(this.indexPath, this.index);
  }

  private writeJson(file: string, data: unknown): void {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  }
}

function addTrigger(prev: CacheAlertBundle | undefined, at: string) {
  const times = [...(prev?.triggerTimes ?? []), at].sort();
  const lastAt = times.at(-1)!;
  const cutoff = Date.parse(lastAt) - ROI_RECHECK_MS;
  const triggerTimes = times.filter(t => Date.parse(t) > cutoff);
  return { triggerTimes, firstAt: triggerTimes[0]!, lastAt, count: triggerTimes.length };
}

function eligible(reason: CacheAlertReason, sample: CacheMonitorSample, anomalyCount = 0): boolean {
  if (!Number.isFinite(Date.parse(sample.at))) return false;
  // 早期版本还会单独投递 severe-drop。
  if (reason === "severe-drop") return sample.warm && !sample.expectedRebuild && sample.severity === "severe";
  return cacheAlertReason(sample, anomalyCount) === reason;
}

function isStableKey(key: string): boolean {
  return /^[^|]+\|[^|]+\|v2\|[^|]*\|/.test(key);
}

function recentVersions(samples: Array<Pick<CacheMonitorSample, "platformSha" | "cliVersion">>) {
  const versions = new Map<string, { platformSha: string; cliVersion: string }>();
  for (const { platformSha, cliVersion } of samples) {
    const key = `${platformSha}|${cliVersion}`;
    versions.delete(key);
    versions.set(key, { platformSha, cliVersion });
  }
  return [...versions.values()].slice(-10);
}

function sameTurn(a: CacheMonitorSample, b: CacheMonitorSample): boolean {
  return a.platformSessionId === b.platformSessionId && a.turnNo === b.turnNo;
}

function dedupSamples(samples: CacheMonitorSample[]): CacheMonitorSample[] {
  const map = new Map<string, CacheMonitorSample>();
  for (const s of samples) map.set(`${s.platformSessionId}:${s.turnNo}`, s);
  return [...map.values()].sort((a, b) => a.at.localeCompare(b.at));
}
