import type { RuntimeStore, SessionBinding } from '@pi-agent/runtime-sessions';

/** 自愈由业务节点发服务通知；其内部会话不另发系统推送。
 * 使用创建操作的持久化来源，兼容已有会话，避免误伤其他内部会话。
 */
export function isSelfHealSession(store: Pick<RuntimeStore, 'operation'>, binding: SessionBinding): boolean {
  if (!binding.internal) return false;
  const operation = store.operation(binding.creationOperationId);
  return operation?.kind === 'create' && operation.platformSessionId === binding.platformSessionId
    && operation.idempotencyKey.startsWith('self-heal-');
}
