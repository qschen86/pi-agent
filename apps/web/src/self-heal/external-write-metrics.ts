/** 外部写入只统计实际建立的冲突；重复的 409 拦截、指纹提示和正常续写不算。 */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { RUNTIME_KINDS, type RuntimeKind } from "@pi-agent/runtime-sessions";
import type { IntakeItem } from "./intake.js";
import type { MetricStatus } from "./metrics.js";

export const EXTERNAL_WRITE_THRESHOLDS = { windowMs: 60 * 60_000, conflictThreshold: 3 } as const;
export const externalWriteMetricKey = (runtimeKind: RuntimeKind) => `metric:external-write:${runtimeKind}`;
const LABELS: Record<RuntimeKind, string> = { codex: "Codex", "claude-code": "Claude Code", pi: "Pi", antigravity: "Antigravity", qodercn: "QoderCN" };
export interface ExternalWriteSample {
  at: string;
  conflictId: string;
  platformSessionId: string;
  runtimeKind: RuntimeKind;
  reason: string;
  evidence?: string;
}
export interface ExternalWriteRuntimeSnapshot {
  runtimeKind: RuntimeKind;
  label: string;
  conflictCount: number;
  sessionCount: number;
  status: MetricStatus;
  recentConflicts: ExternalWriteSample[];
}
export interface ExternalWriteMetricSnapshot {
  fromAt: string;
  toAt: string;
  windowMs: number;
  conflictThreshold: number;
  status: MetricStatus;
  runtimes: ExternalWriteRuntimeSnapshot[];
}

/** 增量读取既有审计账，不再复制一份指标事件。重启重新读账；换文件或截断时重建游标。 */
export class ExternalWriteAuditReader {
  private identity = "";
  private offset = 0;
  private pending: Buffer = Buffer.alloc(0);
  private samples: ExternalWriteSample[] = [];
  constructor(private readonly file: string, private readonly runtimeOfSession: (id: string) => RuntimeKind | undefined) {}

  read(now: Date): ExternalWriteSample[] {
    let fd: number;
    try { fd = openSync(this.file, "r"); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    try {
      const stat = fstatSync(fd), identity = `${stat.dev}:${stat.ino}`;
      if (identity !== this.identity || stat.size < this.offset) {
        this.identity = identity; this.offset = 0; this.pending = Buffer.alloc(0); this.samples = [];
      }
      const buffer = Buffer.alloc(64 * 1024);
      const from = now.getTime() - EXTERNAL_WRITE_THRESHOLDS.windowMs;
      // 保留跨块 UTF-8 字节，完整行再解码，避免中文或大行被切断。
      let pending = this.pending;
      while (this.offset < stat.size) {
        const n = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - this.offset), this.offset);
        if (!n) break;
        this.offset += n;
        const bytes = Buffer.concat([pending, buffer.subarray(0, n)]);
        const last = bytes.lastIndexOf(10);
        if (last < 0) { pending = bytes; continue; }
        for (const line of bytes.subarray(0, last).toString("utf8").split("\n")) {
          if (!line.includes('"external-write"')) continue;
          try {
            const e = JSON.parse(line);
            if (e.type !== "external-write" || typeof e.platformSessionId !== "string" || !e.platformSessionId || typeof e.at !== "string" || !Number.isFinite(Date.parse(e.at)) || Date.parse(e.at) < from) continue;
            const runtimeKind = e.runtimeKind ?? this.runtimeOfSession(e.platformSessionId);
            if (!RUNTIME_KINDS.includes(runtimeKind)) continue;
            this.samples.push({ at: e.at, platformSessionId: e.platformSessionId, runtimeKind,
              conflictId: typeof e.conflictId === "string" && e.conflictId ? e.conflictId : `${e.platformSessionId}:${e.at}`,
              reason: typeof e.reason === "string" ? e.reason : "外部写入冲突",
              ...(typeof e.evidence === "string" ? { evidence: e.evidence } : {}) });
          } catch { /* 坏行不影响其余冲突 */ }
        }
        pending = Buffer.from(bytes.subarray(last + 1));
      }
      this.pending = pending;
      this.samples = this.samples.filter(e => Date.parse(e.at) >= from);
      return [...this.samples];
    } finally { closeSync(fd); }
  }
}

export function evaluateExternalWrites(samples: ExternalWriteSample[], now: Date): ExternalWriteMetricSnapshot {
  const { windowMs, conflictThreshold } = EXTERNAL_WRITE_THRESHOLDS;
  const to = now.getTime(), from = to - windowMs;
  const runtimes = RUNTIME_KINDS.map(runtimeKind => {
    const distinct = new Map<string, ExternalWriteSample>();
    for (const e of samples) {
      const at = Date.parse(e.at);
      if (e.runtimeKind !== runtimeKind || !e.conflictId || !e.platformSessionId || !Number.isFinite(at) || at < from || at > to) continue;
      // 同一会话冲突 ID 固定；同一会话显式恢复后再次冲突，使用新 ID。
      const key = `${e.platformSessionId}:${e.conflictId}`;
      if (!distinct.has(key)) distinct.set(key, e);
    }
    const recentConflicts = [...distinct.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    return { runtimeKind, label: LABELS[runtimeKind], conflictCount: distinct.size,
      sessionCount: new Set(recentConflicts.map(e => e.platformSessionId)).size,
      status: (distinct.size >= conflictThreshold ? "alert" : distinct.size ? "watch" : "ok") as MetricStatus,
      recentConflicts };
  });
  return { fromAt: new Date(from).toISOString(), toAt: now.toISOString(), windowMs, conflictThreshold,
    status: runtimes.some(r => r.status === "alert") ? "alert" : runtimes.some(r => r.status === "watch") ? "watch" : "ok", runtimes };
}

export function buildExternalWriteItem(snapshot: ExternalWriteMetricSnapshot, entry: ExternalWriteRuntimeSnapshot, alertId?: string): IntakeItem {
  const reason = `${entry.label} 近 1 小时发生 ${entry.conflictCount} 次独立外部写入冲突，涉及 ${entry.sessionCount} 个会话，达到 ${snapshot.conflictThreshold} 次触发阈值。`;
  return { board: "session", source: "metric", key: externalWriteMetricKey(entry.runtimeKind),
    title: `指标异常：${entry.label} 外部写入冲突 ${entry.conflictCount} 次`, verdict: "do", confidence: "high", reason,
    impact: { occurrences: entry.conflictCount, sessions: entry.sessionCount, runtimeCount: 1,
      firstSeen: entry.recentConflicts[0]?.at, lastSeen: entry.recentConflicts.at(-1)?.at },
    plan: { title: `核实并修复 ${entry.label} 外部写入冲突异常`,
      rootCause: "冲突频次达到阈值；是否为真实外部写入、迟到续写误报或指纹核对竞态尚待证据核实",
      impact: reason,
      proposal: ["读取指标证据包并核对原生记录、调用 ID 与冲突时间线，先复现并核实根因", "区分真实外部修改与可归属的后台续写；仅修复已证实的误报或检测缺陷", "补回归测试，保留真实外部写入只读保护和用户显式恢复流程"],
      benefit: "减少外部写入误报导致的续聊阻断，保持真实并发写入保护", cost: "中",
      risk: "不得通过关闭检测、自动恢复写入或覆盖原生记录降低冲突次数；真实外部写入应给出结论，不强行改代码",
      acceptance: ["证据支持根因并有复现测试", "合法迟到续写不误报，真实外部写入仍拦截", "同一冲突重复拦截不重复计数，显式恢复后新冲突独立计数"] },
    analysis: [reason, "计数口径：按 runtime 分组，同一会话同一冲突仅计一次；达到 3 次即时检测，同指标 30 分钟冷却。", "阈值代表异常频次，不代表已经证明是检测误报。", ...(alertId ? [`证据文件：metric-alerts/${alertId}.json`] : [])],
    ...(alertId ? { refs: [{ type: "notice" as const, label: `指标证据包 ${alertId}`, href: `/api/diagnostics/metric-alerts/${alertId}` }] } : {}) };
}
