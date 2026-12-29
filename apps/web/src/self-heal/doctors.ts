/** Immutable invocation identity. Historical gaps must never be filled from current defaults. */
import type { RoleModelConfig, StructuredResult } from '@pi-agent/model-port';

export interface HealDoctor {
  stage: string;
  name: string;
  runtime: string;
  model?: string;
  requestedModel?: string;
  effort?: string;
  startedAt?: string;
  finishedAt?: string;
  status: 'ok' | 'failed' | 'running' | 'not-started' | 'unknown';
  sessionId?: string;
  detail?: string;
}
export function invocationDoctor(stage: string, name: string, config: RoleModelConfig, result: Pick<StructuredResult<unknown>, 'ok' | 'attempts'>, runtime = 'model-port'): HealDoctor {
  const attempts = result.attempts ?? [];
  const last = attempts.at(-1);
  const effort = last?.route ? last.route.effort : config.thinking;
  return { stage, name, runtime: last?.route?.runtime ?? runtime, requestedModel: last?.route?.requestedModel ?? `${config.provider}/${config.model}`,
    ...(last?.model ? { model: last.model } : {}), ...(effort ? { effort } : {}),
    ...(attempts[0]?.startedAt ? { startedAt: attempts[0].startedAt } : {}),
    ...(last && Number.isFinite(last.durationMs) && Number.isFinite(Date.parse(last.startedAt)) ? { finishedAt: new Date(Date.parse(last.startedAt) + last.durationMs).toISOString() } : {}),
    status: result.ok ? 'ok' : 'failed' };
}
export interface HealReportRef { runId: string; focus: string }
