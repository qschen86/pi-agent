/**
 * 自愈的 HTTP 接入（设置 → 自愈）：
 * - GET  /api/self-heal                         板块总览（最近一次检查、待处理数、下次夜检时间）+ 定时任务清单
 * - GET  /api/self-heal/boards/:id              板块详情：策略、屏蔽规则、检查历史（含结论与结果状态）、归到这个板块的夜间任务
 * - POST /api/self-heal/run                     手动夜检（待处理为空时返回 nothing-pending，页面二次确认后带 force）
 * - PUT  /api/self-heal/boards/:id/settings     这个板块的分析模型与推理强度
 * - POST /api/self-heal/boards/:id/ignore、DELETE /api/self-heal/ignore/:id   屏蔽 / 恢复一类报错
 * - POST /api/self-heal/findings/:id/decision   待人类审核的结论：批准修复 / 不修复
 * - POST /api/self-heal/findings/merge-clusters 把同一根因被指纹拆开的待审结论合并成一条（其余沉为子项）
 * - POST /api/self-heal/migrate-debug           一次性：旧「平台 / debug」待办 → 结论，然后删掉那些待办（先备份 JSON）
 * 登录、Host、Origin 校验沿用控制台已有中间件。
 */
import type { Context, Hono } from "hono";
import { catalogModel, effortProblem } from "@pi-agent/schemas";
import { scanAgentScheduledTasks } from "../agent-calendar.js";
import type { ServerDiagnostics } from "../diagnostics/server-diagnostics.js";
import { boardById, boardOfTask, isBoardId } from "./boards.js";
import { SelfHealError } from "./service.js";

/** 归到某个板块的夜间任务（来源与 Agent 日历是同一份清单）。 */
const scheduledTasks = () => { try { return scanAgentScheduledTasks().tasks; } catch { return []; } };
export const tasksOfBoard = (board: string) => scheduledTasks().filter((t) => boardOfTask(t.id) === board)
  .map((t) => ({ id: t.id, name: t.name, schedule: t.schedule, status: t.status, description: t.description }));

/**
 * 页面上「定时任务」一栏用的清单：定时任务、它归的板块、频率，三者一次给全。
 * 自愈是唯一入口（原来是单独一页），所以归属板块也一起下发，页面不用再猜。
 */
const taskList = () => scheduledTasks().map((t) => {
  const board = boardOfTask(t.id);
  return {
    id: t.id, app: t.app, scene: t.scene, name: t.name, schedule: t.schedule, status: t.status,
    description: t.description, board, boardName: boardById(board)?.name ?? board
  };
});

export function mountSelfHealRoutes(app: Hono, diagnostics: ServerDiagnostics | undefined): void {
  const service = () => diagnostics?.selfHeal;
  const off = (c: Context) => c.json({ error: "自愈没有接上", code: "SELF_HEAL_OFF" }, 404);
  const fail = (c: Context, e: unknown) => {
    if (e instanceof SelfHealError) return c.json({ error: e.message, code: e.code }, e.status as 404 | 409 | 502);
    throw e;
  };
  const body = async (c: Context): Promise<Record<string, unknown>> => { const b = await c.req.json().catch(() => ({})); return b && typeof b === "object" ? b as Record<string, unknown> : {}; };

  app.get("/api/self-heal", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const overview = s.overview() as { boards: Array<{ id: string }>; pending?: unknown };
    // 页面入口带上「现在有没有要处理的」（只读、缓存 60 秒）；正在跑时用上次判定的快照，不增负担
    const pending = s.isRunning() ? null : await s.pending().catch(() => null);
    const tasks = taskList();
    return c.json({
      ...overview,
      pending: pending ?? overview.pending ?? null,
      boards: overview.boards.map((b) => ({ ...b, taskCount: tasks.filter((t) => boardOfTask(t.id) === b.id).length })),
      tasks
    });
  });
  app.get("/api/self-heal/boards/:id", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const id = c.req.param("id");
    if (!isBoardId(id)) return c.json({ error: "没有这个板块", code: "BOARD_NOT_FOUND" }, 404);
    return c.json({ ...s.boardDetail(id), running: s.isRunning(), tasks: tasksOfBoard(id) });
  });
  app.post("/api/self-heal/run", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const b = await body(c);
    // force：页面已经告知「没有新增待处理」、用户仍然要重跑
    const r = await s.start("manual", b["force"] === true ? { force: true } : {});
    if ("skipped" in r) {
      return r.skipped === "nothing-pending"
        ? c.json({ ok: false, skipped: r.skipped, detail: r.detail, pending: r.pending ?? null })
        : c.json({ error: r.detail, code: "SELF_HEAL_RUNNING" }, 409);
    }
    void r.done.catch((e) => diagnostics?.store.noteError(e));
    return c.json({ ok: true, started: true, runId: r.id }, 202);
  });
  app.put("/api/self-heal/boards/:id/settings", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const id = c.req.param("id");
    if (!isBoardId(id)) return c.json({ error: "没有这个板块", code: "BOARD_NOT_FOUND" }, 404);
    const b = await body(c);
    const model = typeof b["model"] === "string" ? b["model"].trim() : "", effort = typeof b["effort"] === "string" ? b["effort"].trim() : "";
    if (model && !catalogModel(model)) return c.json({ error: `${model} 不在平台模型目录里`, code: "SELF_HEAL_MODEL" }, 400);
    const problem = effort ? effortProblem(model || "deepseek/deepseek-flash", effort) : undefined;
    if (problem) return c.json({ error: problem, code: "SELF_HEAL_EFFORT" }, 400);
    return c.json({ settings: s.store.setBoardSettings(id, { model, effort }) });
  });
  app.post("/api/self-heal/boards/:id/ignore", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const id = c.req.param("id");
    if (!isBoardId(id)) return c.json({ error: "没有这个板块", code: "BOARD_NOT_FOUND" }, 404);
    const b = await body(c);
    const match = typeof b["match"] === "string" ? b["match"].trim() : "";
    if (match.length < 3 || match.length > 200) return c.json({ error: "屏蔽关键词需要 3 到 200 个字", code: "SELF_HEAL_IGNORE_INPUT" }, 400);
    const reason = typeof b["reason"] === "string" ? b["reason"].trim().slice(0, 200) : "";
    return c.json({ rule: s.store.addIgnore(id, match, reason) }, 201);
  });
  app.delete("/api/self-heal/ignore/:id", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    return s.store.removeIgnore(c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "没有这条屏蔽规则", code: "IGNORE_NOT_FOUND" }, 404);
  });
  app.post("/api/self-heal/migrate-debug", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    try { return c.json(await s.migrateDebug()); }
    catch (e) { return fail(c, e); }
  });
  app.post("/api/self-heal/findings/merge-clusters", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const b = await body(c);
    const board = typeof b["board"] === "string" && isBoardId(b["board"]) ? b["board"] : undefined;
    return c.json(s.mergeClusters(board ? { board } : {}));
  });
  app.post("/api/self-heal/findings/:id/decision", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const b = await body(c);
    if (b["decision"] !== "approve" && b["decision"] !== "reject") return c.json({ error: "decision 只能是 approve 或 reject", code: "SELF_HEAL_DECISION_INPUT" }, 400);
    try { return c.json({ finding: await s.decide(c.req.param("id"), b["decision"]) }); }
    catch (e) { return fail(c, e); }
  });
}
