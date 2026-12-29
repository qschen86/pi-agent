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

/** 两端和重启补发共用同一请求键，通知寿命从确认终态时起算。 */
export function deploymentNotices(b: SessionBinding) {
  const results = b.deploymentResults ?? [];
  // 升级前的成功回执仍可在有效期内补发，不为历史会话补造未读。
  const old = b.autoDeployment;
  const events = old?.succeededAt && !results.some(r => r.requestId === old.requestId)
    ? [{ requestId: old.requestId, at: old.succeededAt, failed: false }, ...results] : results;
  return events.map(r => ({
    id: `deploy:${b.platformSessionId}:${r.requestId}`,
    kind: r.failed ? "failed" as const : "completed" as const,
    at: Date.parse(r.at)
  }));
}
