/**
 * 上下文缓存监控的证据包 + 自愈入口：
 * - 不再建待办：告警落成证据包（结构化 JSON，只读 HTTP 接口可查），由报错夜检取走分析、出结论；
 * - 按 dedupKey（runtime + 异常类型 + 平台版本 + CLI 版本）去重：同一根因只追加样本、更新证据包，绝不产生告警风暴；
 * - 人的决策（批准修复 / 不修复 / 以后忽略这类）在自愈里做。
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CacheAlertEvent, CacheAlertReason, CacheMonitorSample, RuntimeKind } from "@pi-agent/runtime-sessions";
import { RUNTIME_LABEL } from "@pi-agent/runtime-sessions";
import type { IntakeItem } from "./self-heal/intake.js";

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
  const prefixLine = bundle.prefixChangedFields.length
    ? `前缀指纹：同版本内发生漂移（${bundle.prefixChangedFields.join("；")}）`
    : "前缀指纹：平台侧系统提示与 MCP 传参哈希未变（需排查上游 CLI / 服务端 / 隐式配置变化）";
  const recentLines = bundle.samples.slice(-5).map((s) =>
    `- ${s.at.slice(0, 19).replace("T", " ")}Z · 会话 ${s.platformSessionId}${s.sessionTitle ? `（${s.sessionTitle}）` : ""} 第 ${s.turnNo} 轮 · 空闲 ${fmtGap(s.idleMs)} · 上轮 ${fmtTokens(s.prevContextTokens)} → 首调命中 ${fmtPct(s.hitRate)}（多算约 ${fmtTokens(s.wastedTokens)} tokens，来源 ${s.source}）`
  );
  const windowLine = bundle.windowSize && bundle.windowAnomalyCount !== undefined
    ? `滑动窗口：近 ${bundle.windowCount ?? bundle.windowSize} 次（周期 ${bundle.windowSize} 次）中累计 ${bundle.windowAnomalyCount} 次低于基线 ${baseStr}`
    : "";
  const title = `缓存监控：${bundle.runtimeLabel} ${REASON_TITLE[bundle.reason]}（首调 ${hitStr}，基线 ${baseStr}）`;
  return {
    board: "runtime", source: "cache", key: `cache:${bundle.dedupKey}`, title: title.slice(0, 60),
    impact: { occurrences: Math.max(bundle.count, bundle.windowAnomalyCount ?? 0) },
    verdict: "do", confidence: bundle.reason === "degraded-streak" ? "medium" : "high",
    reason: `${bundle.runtimeLabel}（${bundle.model}）在 ${Math.round(bundle.warmWindowMs / 60_000)} 分钟热窗内续聊，跨回合首调命中率掉至 ${hitStr}（基线 ${baseStr}）${windowLine ? `，${windowLine}` : ""}，已累计触发 ${bundle.count} 次。${prefixLine}`,
    plan: {
      title: title.slice(0, 40),
      rootCause: bundle.prefixChangedFields.length
        ? `同版本内前缀 / MCP 传参漂移：${bundle.prefixChangedFields.join("、")}`
        : "平台前缀哈希没变，需要排查上游 CLI / 服务端 / 隐式配置：为什么同样的上下文不再命中缓存",
      impact: `热续聊的首轮请求反复按全量上下文计费：单次多算约 ${fmtTokens(latest.wastedTokens)} tokens，累计 ${bundle.count} 次；同时让首轮变慢`,
      proposal: [
        "读证据包，对比前后轮的提示词前缀与 MCP 传参，定位是哪一段变化让缓存失效",
        "把变化点修掉（或把易变内容移到稳定前缀之后），保证同版本内前缀哈希稳定",
        "补一条回归：同版本热续聊首调命中率不低于基线"
      ],
      benefit: `恢复热续聊首调命中率到基线 ${baseStr} 以上，少花的 tokens 直接体现在费用和首轮速度上`,
      cost: "未评估",
      risk: "改提示词结构可能影响模型行为，需要门禁回归确认",
      acceptance: [
        `定位 ${bundle.runtimeLabel} 热续聊首调缓存未命中的根因`,
        `修复后新开会话跨回合首调命中率恢复至基线 ${baseStr} 以上，并补齐回归测试`
      ]
    },
    analysis: [
      `运行时：${bundle.runtimeLabel}（${bundle.model}）；平台 ${bundle.platformSha.slice(0, 12)} · CLI ${bundle.cliVersion}`,
      ...(windowLine ? [windowLine] : []),
      prefixLine,
      "最近触发样本：", ...recentLines,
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

  private async handleAsync(event: CacheAlertEvent): Promise<{ alertId: string; dedupKey: string; updated: boolean } | undefined> {
    if (this.opts.isServing && !(await this.opts.isServing())) return undefined;
    const now = event.sample.at || new Date().toISOString();
    const existing = this.index.byKey[event.dedupKey];
    const existingOpen = existing;

    if (existingOpen) {
      const prevBundle = this.readBundle(existingOpen.alertId);
      const mergedSamples = dedupSamples([...(prevBundle?.samples ?? []), ...event.recentSamples, event.sample]).slice(-10);
      const changedFields = [...new Set([...(prevBundle?.prefixChangedFields ?? []), ...event.sample.prefixChangedFields])];
      const nextCount = existingOpen.count + 1;
      const bundle: CacheAlertBundle = {
        schema: 1,
        alertId: existingOpen.alertId,
        dedupKey: event.dedupKey,
        reason: event.reason,
        reasonLabel: REASON_TITLE[event.reason],
        runtimeKind: event.runtimeKind,
        runtimeLabel: RUNTIME_LABEL[event.runtimeKind],
        model: event.model,
        platformSha: event.platformSha,
        cliVersion: event.cliVersion,
        expectedMinHitRate: event.expectedMinHitRate,
        warmWindowMs: event.warmWindowMs,
        ...(event.windowSize !== undefined ? { windowSize: event.windowSize } : {}),
        ...(event.windowCount !== undefined ? { windowCount: event.windowCount } : {}),
        ...(event.windowAnomalyCount !== undefined ? { windowAnomalyCount: event.windowAnomalyCount } : {}),
        count: nextCount,
        firstAt: existingOpen.firstAt,
        lastAt: now,
        prefixChangedFields: changedFields,
        recentCommits: prevBundle?.recentCommits?.length ? prevBundle.recentCommits : readRecentCommits(this.opts.repoRoot),
        samples: mergedSamples
      };
      this.writeJson(this.bundlePath(existingOpen.alertId), bundle);
      this.index.byKey[event.dedupKey] = { ...existingOpen, count: nextCount, lastAt: now };
      this.saveIndex();
      try { this.onTriggered?.({ alertId: existingOpen.alertId, dedupKey: event.dedupKey, updated: true, bundle }); } catch { /* 回调失败不影响落盘 */ }
      return { alertId: existingOpen.alertId, dedupKey: event.dedupKey, updated: true };
    }

    const alertId = `ca-${randomUUID().slice(0, 12)}`;
    const bundlePath = this.bundlePath(alertId);
    const samples = dedupSamples([...event.recentSamples, event.sample]).slice(-10);
    const bundle: CacheAlertBundle = {
      schema: 1,
      alertId,
      dedupKey: event.dedupKey,
      reason: event.reason,
      reasonLabel: REASON_TITLE[event.reason],
      runtimeKind: event.runtimeKind,
      runtimeLabel: RUNTIME_LABEL[event.runtimeKind],
      model: event.model,
      platformSha: event.platformSha,
      cliVersion: event.cliVersion,
      expectedMinHitRate: event.expectedMinHitRate,
      warmWindowMs: event.warmWindowMs,
      ...(event.windowSize !== undefined ? { windowSize: event.windowSize } : {}),
      ...(event.windowCount !== undefined ? { windowCount: event.windowCount } : {}),
      ...(event.windowAnomalyCount !== undefined ? { windowAnomalyCount: event.windowAnomalyCount } : {}),
      count: 1,
      firstAt: now,
      lastAt: now,
      prefixChangedFields: [...event.sample.prefixChangedFields],
      recentCommits: readRecentCommits(this.opts.repoRoot),
      samples
    };
    this.writeJson(bundlePath, bundle);
    this.index.byKey[event.dedupKey] = { alertId, dedupKey: event.dedupKey, count: 1, firstAt: now, lastAt: now };
    this.saveIndex();
    try { this.onTriggered?.({ alertId, dedupKey: event.dedupKey, updated: false, bundle }); } catch { /* 回调失败不影响落盘 */ }
    return { alertId, dedupKey: event.dedupKey, updated: false };
  }

  /** 报错夜检取候选：每个去重键一条，样本与次数都是最新的；人的决定交给自愈去重。 */
  intakeItems(): IntakeItem[] {
    const out: IntakeItem[] = [];
    for (const entry of Object.values(this.index.byKey)) {
      const bundle = this.readBundle(entry.alertId);
      if (bundle) out.push(cacheAlertItem(bundle));
    }
    return out;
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

function dedupSamples(samples: CacheMonitorSample[]): CacheMonitorSample[] {
  const map = new Map<string, CacheMonitorSample>();
  for (const s of samples) map.set(`${s.platformSessionId}:${s.turnNo}:${s.at}`, s);
  return [...map.values()].sort((a, b) => a.at.localeCompare(b.at));
}
