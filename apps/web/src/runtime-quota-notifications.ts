import { createHash } from 'node:crypto';
import type { RateLimitSnapshot, RuntimeSessionManager } from '@pi-agent/runtime-sessions';
import type { ServiceNoticeInput, ServiceNotifications } from './service-notifications.js';

export interface QuotaChange { previous?: RateLimitSnapshot; current: RateLimitSnapshot }
const percent = (value: number | null): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
/** 与卡片（rtQuotaUsedPct）一致：向下取整，+1e-6 消除浮点噪声，仅真到 100% 才算 100%。 */
const usedPercentInt = (value: number): number => Math.max(0, Math.min(100, Math.floor(value + 1e-6)));
/** 与卡片告急线（≥95%）一致：同周期提前恢复必须先接近耗尽，且显著回落。 */
const NEAR_EXHAUSTED_PERCENT = 95;
const SIGNIFICANT_DROP_PERCENT = 20;
type QuotaWindow = RateLimitSnapshot['windows'][number];
const isWeekly = (w: QuotaWindow): boolean => w.windowMinutes === 10080 || w.label.startsWith('周窗口');
const isHourly = (w: QuotaWindow): boolean => !isWeekly(w) && (w.windowMinutes != null ? w.windowMinutes <= 1440 : /小时|分钟/.test(w.label));

/** 时间到了不代表已恢复：必须有后续有效采样，且真正跨 resetsAt 换期，或之前接近耗尽后显著回落。 */
export function quotaRecoveryNotices({ previous, current }: QuotaChange): ServiceNoticeInput[] {
  if (!previous?.available || !current.available || previous.identityScopeId !== current.identityScopeId || previous.runtimeKind !== current.runtimeKind) return [];
  const before = Date.parse(previous.sampledAt), at = Date.parse(current.sampledAt);
  if (!Number.isFinite(before) || !Number.isFinite(at) || at <= before) return [];
  // 同模型组的周额度已用完时，小时级窗口恢复了也用不了，不通知。
  const weeklyExhausted = (group: string | undefined) => current.windows.some(w => isWeekly(w) && w.group === group && percent(w.usedPercent) && usedPercentInt(w.usedPercent) >= 100);
  return current.windows.flatMap(window => {
    if (isHourly(window) && weeklyExhausted(window.group)) return [];
    const old = previous.windows.find(w => w.label === window.label && w.group === window.group);
    if (!old || !percent(old.usedPercent) || !percent(window.usedPercent)) return [];
    const oldUsed = usedPercentInt(old.usedPercent), used = usedPercentInt(window.usedPercent);
    if (used >= 100) return [];
    const oldReset = Date.parse(old.resetsAt ?? ''), reset = Date.parse(window.resetsAt ?? '');
    const hasReset = Number.isFinite(oldReset) && Number.isFinite(reset);
    const rollover = hasReset && oldReset <= at && reset > oldReset && reset > at && oldUsed > 0 && used < oldUsed;
    // 手动重置也可能在原定时间之前发生；必须之前接近耗尽且显著回落，避免把同周期微调或上游波动误报为已重置。
    const significantDrop = oldUsed - used >= SIGNIFICANT_DROP_PERCENT;
    const recovered = significantDrop && (hasReset ? oldUsed >= NEAR_EXHAUSTED_PERCENT && reset >= oldReset && reset > at : oldUsed === 100);
    if (!rollover && !recovered) return [];
    const cycle = Number.isFinite(reset) ? reset : Number.isFinite(oldReset) ? oldReset : before;
    const id = createHash('sha256').update(JSON.stringify([current.runtimeKind, current.identityScopeId, window.group ?? '', window.label, cycle])).digest('hex');
    const runtime = ({ codex: 'Codex', 'claude-code': 'Claude Code', pi: 'Pi', antigravity: 'Antigravity', qodercn: 'Qoder CN' } as const)[current.runtimeKind];
    const label = [window.group, window.label].filter(Boolean).join(' · ');
    return [{ id: `quota-recovery:${id}`, scene: 'quota-recovery' as const, app: 'Runtime', title: `${runtime} 额度已恢复`,
      body: `Runtime：${runtime}\n额度窗口：${label}\n最新用量：已用 ${used}%，剩余 ${100 - used}%`,
      href: '#/rt', at: current.sampledAt }];
  });
}

export function watchQuotaRecovery(runtime: RuntimeSessionManager, inbox: ServiceNotifications, signal?: AbortSignal): void {
  if (signal?.aborted) return;
  const changed = (change: QuotaChange) => {
    try { for (const notice of quotaRecoveryNotices(change)) inbox.publish(notice); }
    catch (error) { console.warn('[quota-recovery] 通知写入失败：', (error as Error).message); }
  };
  const stop = () => { runtime.off('rate-limit', changed); runtime.off('shutdown', stop); signal?.removeEventListener('abort', stop); };
  runtime.on('rate-limit', changed);
  runtime.once('shutdown', stop);
  signal?.addEventListener('abort', stop, { once: true });
}
