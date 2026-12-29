import type { Context, Hono } from 'hono';
import { AlignmentError, type MemoryAlignmentService } from './service.js';

/**
 * 记忆对齐 API（docs/requirements/memory-alignment）：状态、手动跑一轮 / 首次扫描确认、逐条裁决。
 * 里面有各 runtime 记忆原文，与记忆 harness 同口径：已登录本机，或公网需「控制」权限。
 */
export function mountMemoryAlignmentRoutes(app: Hono, service: MemoryAlignmentService, ctx: { allowed: (c: Context) => boolean }): void {
  const guard = (c: Context): Response | undefined => {
    c.header('Cache-Control', 'private, no-store');
    if (!ctx.allowed(c)) return c.json({ error: '控制权限未开启', code: 'RT_FORBIDDEN' }, 403);
    return undefined;
  };
  const fail = (c: Context, e: unknown): Response => {
    if (e instanceof AlignmentError) return c.json({ error: e.message, code: e.code }, e.code === 'not-found' ? 404 : e.code === 'busy' ? 409 : e.code === 'unavailable' ? 503 : 400);
    return c.json({ error: (e as Error)?.message || '记忆对齐暂时不可用', code: 'storage-error' }, 503);
  };
  const body = async (c: Context): Promise<Record<string, unknown>> => { try { const v = await c.req.json(); return v && typeof v === 'object' ? v as Record<string, unknown> : {}; } catch { return {}; } };

  app.get('/api/memory/harness/alignment', c => {
    const denied = guard(c); if (denied) return denied;
    try { return c.json(service.view()); } catch (e) { return fail(c, e); }
  });

  /** 首次全量带 confirm（预估的 token）；之后不带 confirm 就是手动跑一轮（后台跑，立即返回）。 */
  app.post('/api/memory/harness/alignment/run', async c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const b = await body(c);
      if (b.confirm !== undefined) return c.json(service.confirm(b.confirm));
      if (service.isRunning()) return c.json({ started: false, running: true });
      void service.run('manual').catch(() => undefined);
      return c.json({ started: true });
    } catch (e) { return fail(c, e); }
  });

  app.post('/api/memory/harness/alignment/findings/:id/decide', async c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const b = await body(c);
      if (typeof b.choice !== 'string') throw new AlignmentError('invalid-input', '缺少选择');
      return c.json(service.decide(c.req.param('id'), b.choice, { statement: b.statement }));
    } catch (e) { return fail(c, e); }
  });
}
