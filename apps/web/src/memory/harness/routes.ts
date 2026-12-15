import type { Context, Hono } from 'hono';
import { compress } from 'hono/compress';
import { MemoryHarnessError, type MemoryHarnessService } from './service.js';

/**
 * 记忆 harness API（需求见 docs/requirements/memory-harness）。
 * 台账里有会话编号和用户原话片段，与公共记忆同口径：已登录本机，或公网需「控制」权限。
 * 历史回填不在这里：会话事件有上千个文件、合计上 GB，放进服务进程会卡住请求，走离线脚本 scripts/memory-harness-backfill.ts。
 */
export function mountMemoryHarnessRoutes(app: Hono, service: MemoryHarnessService, ctx: { allowed: (c: Context) => boolean; localOnly?: (c: Context) => boolean }): void {
  app.use('/api/memory/harness/*', compress());
  const guard = (c: Context): Response | undefined => {
    c.header('Cache-Control', 'private, no-store');
    if (!ctx.allowed(c)) return c.json({ error: '控制权限未开启', code: 'RT_FORBIDDEN' }, 403);
    return undefined;
  };
  const fail = (c: Context, e: unknown): Response => {
    if (e instanceof MemoryHarnessError) return c.json({ error: e.message, code: e.code }, e.code === 'not-found' ? 404 : 400);
    return c.json({ error: '记忆 harness 数据暂时读不到', code: 'storage-error' }, 503);
  };
  const text = (c: Context, key: string): string | undefined => { const v = c.req.query(key)?.trim(); return v ? v.slice(0, 120) : undefined; };

  /** 首页：等你拍板、近 7 天成效、规则与条目。 */
  app.get('/api/memory/harness/overview', c => {
    const denied = guard(c); if (denied) return denied;
    try { return c.json(service.overview()); } catch (e) { return fail(c, e); }
  });

  /** 逐轮台账：按记忆 / 规则 / 会话筛。 */
  app.get('/api/memory/harness/turns', c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const limit = Number(c.req.query('limit'));
      const sessionId = text(c, 'sessionId'), topicId = text(c, 'topicId'), ruleId = text(c, 'ruleId');
      return c.json(service.turns({ ...(sessionId ? { sessionId } : {}), ...(topicId ? { topicId } : {}), ...(ruleId ? { ruleId } : {}), ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}) }));
    } catch (e) { return fail(c, e); }
  });

  /** 规则详情：一条规则的逐轮记录，可按结果筛、分页。 */
  app.get('/api/memory/harness/rule-turns', c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const offset = Number(c.req.query('offset')), limit = Number(c.req.query('limit'));
      const topicId = text(c, 'topicId'), ruleId = text(c, 'ruleId'), result = text(c, 'result');
      return c.json(service.ruleTurns({ ...(topicId ? { topicId } : {}), ...(ruleId ? { ruleId } : {}), ...(result ? { result } : {}), ...(Number.isFinite(offset) && offset > 0 ? { offset } : {}), ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}) }));
    } catch (e) { return fail(c, e); }
  });

  /** 一个会话里标过「判错了」的（轮次, 记忆）。 */
  app.get('/api/memory/harness/marks', c => {
    const denied = guard(c); if (denied) return denied;
    const sessionId = text(c, 'sessionId');
    if (!sessionId) return c.json({ error: '需要会话编号', code: 'invalid-input' }, 400);
    try { return c.json({ items: service.marksOf(sessionId) }); } catch (e) { return fail(c, e); }
  });

  /** 标「判错了」/ 撤销：只记进台账、计入规则的误报数，不改变当轮结果。 */
  app.post('/api/memory/harness/marks', async c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const b = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!b || Array.isArray(b) || typeof b !== 'object') throw new MemoryHarnessError('invalid-input', '请求格式不对');
      return c.json(service.mark(b));
    } catch (e) { return fail(c, e); }
  });

  /** 手动跑一次每周数据复看（与定时任务同一个入口）。 */
  app.post('/api/memory/harness/review', c => {
    const denied = guard(c); if (denied) return denied;
    try { const r = service.review(); return c.json({ at: r.at, attention: r.attention, fresh: r.fresh.length, notified: r.notified }); } catch (e) { return fail(c, e); }
  });

  /** 对账：台账汇总 vs 旧的累计计数。 */
  app.get('/api/memory/harness/reconcile', c => {
    const denied = guard(c); if (denied) return denied;
    try { return c.json({ items: service.reconcile() }); } catch (e) { return fail(c, e); }
  });

  /** 切换强约束规则模式（observe 观察期 ⇄ enforce 正式打回）。 */
  app.post('/api/memory/harness/rules/mode', async c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const b = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!b || Array.isArray(b) || typeof b !== 'object') throw new MemoryHarnessError('invalid-input', '请求格式不对');
      return c.json(service.setRuleMode(b));
    } catch (e) { return fail(c, e); }
  });

  /** 开关软约束遵守度抽样（默认关闭，用户确认后开启）。 */
  app.post('/api/memory/harness/sampling', async c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const b = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!b || Array.isArray(b) || typeof b !== 'object') throw new MemoryHarnessError('invalid-input', '请求格式不对');
      return c.json(service.setSamplingEnabled(b.enabled));
    } catch (e) { return fail(c, e); }
  });

  /** 手动触发一次软约束抽样（受每日 20 轮上限约束）。 */
  app.post('/api/memory/harness/sampling/run', async c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const b = await c.req.json().catch(() => ({})) as Record<string, unknown> | null;
      const force = b?.force === true;
      const limit = typeof b?.limit === 'number' && Number.isFinite(b.limit) && b.limit > 0 ? Math.floor(b.limit) : undefined;
      return c.json(await service.runSampling({ force, ...(limit ? { limit } : {}) }));
    } catch (e) { return fail(c, e); }
  });

  /** 90 天久未复核条目处置：保留（重置 90 天）或降为素材。 */
  app.post('/api/memory/harness/topics/:id/review', async c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const b = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!b || Array.isArray(b) || typeof b !== 'object') throw new MemoryHarnessError('invalid-input', '请求格式不对');
      return c.json(service.reviewTopic(c.req.param('id'), b));
    } catch (e) { return fail(c, e); }
  });

  /** 把因重提自动升常驻的条目一键退回按需层。 */
  app.post('/api/memory/harness/topics/:id/revert-tier', async c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const b = await c.req.json().catch(() => ({})) as Record<string, unknown> | null;
      const input = b && !Array.isArray(b) && typeof b === 'object' ? b : {};
      return c.json(service.revertAutoPromotedTier(c.req.param('id'), input));
    } catch (e) { return fail(c, e); }
  });

  /** 人工核查重提告警并清出首页「等你拍板」提醒（第三步 3A）。 */
  app.post('/api/memory/harness/topics/:id/ack-repeats', async c => {
    const denied = guard(c); if (denied) return denied;
    try {
      const b = await c.req.json().catch(() => ({})) as Record<string, unknown> | null;
      const input = b && !Array.isArray(b) && typeof b === 'object' ? b : {};
      return c.json(service.acknowledgeRepeats(c.req.param('id'), input));
    } catch (e) { return fail(c, e); }
  });

  const body = async (c: Context): Promise<Record<string, unknown>> => {
    const b = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!b || Array.isArray(b) || typeof b !== 'object') throw new MemoryHarnessError('invalid-input', '请求格式不对');
    return b;
  };

  /** 人工指定领域归属（第三步 3C）：personal / design / dev / security。 */
  app.post('/api/memory/harness/topics/:id/ownership', async c => {
    const denied = guard(c); if (denied) return denied;
    try { const b = await body(c); return c.json(service.setOwnership(c.req.param('id'), { area: b.area })); } catch (e) { return fail(c, e); }
  });

  /** 正文注入方式（第三步 3C）：full / rule-only。 */
  app.post('/api/memory/harness/topics/:id/inject-mode', async c => {
    const denied = guard(c); if (denied) return denied;
    try { const b = await body(c); return c.json(service.setInjectMode(c.req.param('id'), { mode: b.mode })); } catch (e) { return fail(c, e); }
  });

  /** 移交通道（第三步 3C）：propose / approve / complete / reject / restore。 */
  app.post('/api/memory/harness/topics/:id/handoff', async c => {
    const denied = guard(c); if (denied) return denied;
    try { return c.json(service.handoffAction(c.req.param('id'), await body(c))); } catch (e) { return fail(c, e); }
  });

  /** 存量归属审计（第三步 3C）：GET 先看预估，POST 执行。 */
  app.get('/api/memory/harness/ownership/audit', c => {
    const denied = guard(c); if (denied) return denied;
    try { return c.json(service.ownershipAuditEstimate()); } catch (e) { return fail(c, e); }
  });
  app.post('/api/memory/harness/ownership/audit', async c => {
    const denied = guard(c); if (denied) return denied;
    try { return c.json(await service.auditOwnership()); } catch (e) { return fail(c, e); }
  });

  /** 部署登记节点核对（第三步 3B，仅限本机调用）：检查受管会话 CLI 登记部署前是否满足前置强约束。 */
  app.post('/api/memory/harness/deploy-check', async c => {
    c.header('Cache-Control', 'private, no-store');
    if (ctx.localOnly ? !ctx.localOnly(c) : !ctx.allowed(c)) return c.json({ error: '仅本机可调用部署登记核对', code: 'RT_FORBIDDEN' }, 403);
    try {
      const b = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (!b || Array.isArray(b) || typeof b !== 'object') throw new MemoryHarnessError('invalid-input', '请求格式不对');
      return c.json(service.checkDeployRequest(b));
    } catch (e) { return fail(c, e); }
  });
}
