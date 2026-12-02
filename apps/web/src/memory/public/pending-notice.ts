import type { ServiceNoticeInput } from '../../service-notifications.js';
import type { PendingCounts } from './pipeline/service.js';

/**
 * 记忆的「待决策」→ 通知服务的一条消息（场景 memory-pending）。
 *
 * 冲突要裁决新旧说法、归属待判定要选给谁用，裁决之前会话读不到新的说法，所以出现时就记一条。
 * id 带上条数与最新一条的时间：同一种待决策只记一次（每轮运行都落盘，但不刷屏），
 * 裁决完又有新的待决策时时间变了，才会再记一条。没有待决策就不记。
 */
export function memoryPendingNotice(counts: Omit<PendingCounts, 'trigger'>): ServiceNoticeInput | null {
  const total = Math.max(0, counts.conflicts) + Math.max(0, counts.pendingScopes);
  if (!total) return null;
  const parts = [counts.conflicts ? `${counts.conflicts} 条冲突等你裁决` : '', counts.pendingScopes ? `${counts.pendingScopes} 条归属等你判定` : ''].filter(Boolean).join('，');
  return {
    id: `memory-pending:${counts.conflicts}:${counts.pendingScopes}:${counts.newest}`,
    app: '平台记忆',
    scene: 'memory-pending',
    title: `记忆有 ${total} 条待你决策`,
    body: `${parts}。裁决之前，新的说法不会被会话读到；到「设置 · 记忆」里处理。`,
    href: '#/settings/memory'
  };
}
