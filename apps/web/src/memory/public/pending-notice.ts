import type { ServiceNoticeInput } from '../../service-notifications.js';
import type { PendingCounts } from './pipeline/service.js';
import type { HeldDistill } from './pipeline/types.js';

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
    href: '#/settings/memoryharness'
  };
}

/**
 * 每日提炼被闸门挂起（v4.33）：待提炼的会话太多 / 预计花费太高，只处理了最近的一部分，其余等人确认。
 * 通知一次挂起记一条（按挂起时间去重）。确认方式：在任意会话里让 Agent 继续（它会先报预估，再调重新提炼接口）。
 */
export function memoryHeldNotice(held: HeldDistill): ServiceNoticeInput {
  const usd = held.estimatedUsd >= 0.01 ? `约 $${held.estimatedUsd.toFixed(2)}` : '不到 $0.01';
  return {
    id: `memory-held:${held.at}`,
    app: '平台记忆',
    scene: 'memory-pending',          // 也是「等你决策」，和冲突 / 归属待判定共用一个开关，不新增设置项
    title: `记忆提炼暂停：还有 ${held.sessionIds.length} 个会话等你确认`,
    body: `这次要提炼的会话比平时多很多，只处理了最近的一部分。剩下的预计 ${Math.round(held.estimatedTokens / 1000)}k token、${usd}（峰时价，谷时减半）。确认继续的话，在任意会话里说「继续提炼被挂起的记忆」。`,
    href: '#/settings/memoryharness'
  };
}
