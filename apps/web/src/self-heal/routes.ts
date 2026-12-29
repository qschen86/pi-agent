/**
 * 自愈的 HTTP 接入（设置 → 自愈）：
 * - GET  /api/self-heal                         每日体检列表（最近 14 轮，每轮按自愈层给检测 / 修复 / 待决策）+ 定时任务 + 分层 + 板块
 * - GET  /api/self-heal/pending                 跨板块「等你决定」汇总（含确认部署、部署未上线、待审核、处理失败）
 * - GET  /api/self-heal/rounds/:runId           这一轮：结论与决定（待决定在前）、按板块的检查明细、当时的判定快照
 * - GET  /api/self-heal/boards/:id              板块详情：策略、屏蔽规则、检查历史（含结论与结果状态）、归到这个板块的夜间任务
 * - POST /api/self-heal/run                     手动夜检（待处理为空时返回 nothing-pending，页面二次确认后带 force）
 * - POST /api/self-heal/intake                  独立进程的定时任务投递一条候选（不再自己建待办），夜检时一起处理
 * - PUT  /api/self-heal/boards/:id/settings     这个板块的分析模型与推理强度
 * - POST /api/self-heal/boards/:id/ignore、DELETE /api/self-heal/ignore/:id   屏蔽 / 恢复一类报错
 * - POST /api/self-heal/findings/:id/decision   待人类审核的结论：批准修复 / 不修复（UI 结论的不修复可带 reason / note，沉淀成界面裁定）
 * - DELETE /api/self-heal/ui-rulings/:id   撤销一条界面裁定
 * - GET  /api/self-heal/polish-rulings          部署前界面检查（L1）的先例（会话里的「界面检查」卡片据此标「已放行」）
 * - POST /api/self-heal/polish-rulings          会话里对一处界面检查问题判「不用修」：记成先例，之后的界面检查同页同类同元素直接放行
 * - POST /api/self-heal/findings/:id/deploy     修复已提交、等你确认部署的结论：让修复会话部署上线
 * - POST /api/self-heal/findings/decisions      批量不修复（{ decision: "reject", ids, reason?, note? }）：逐条判、返回 done / failed；不含批准修复、等确认部署的、「规范该调整」
 * - POST /api/self-heal/findings/merge-clusters 把同一根因被指纹拆开的待审结论合并成一条（其余沉为子项）
 * - POST /api/self-heal/migrate-debug           一次性：旧「平台 / debug」待办 → 结论，然后删掉那些待办（先备份 JSON）
 * - GET  /api/self-heal/daily-reports           自愈日报（最近 30 份，最新在前）+ 今天的预算用量
 * - GET/PUT /api/self-heal/budget               每日预算：模型调用费、修复会话数、订阅额度给你留多少
 * - GET  /api/self-heal/watches                 效果观察：全部观察（带当前进度）+ 可观察的指标清单
 * - POST /api/self-heal/watches                 登记一条效果观察（迭代上线后，scripts/self-heal-watch.mjs add）
 * - POST /api/self-heal/watches/:id/close       手动关闭一条观察（{ reason? }）
 * 登录、Host、Origin 校验沿用控制台已有中间件。
 */
import type { Context, Hono } from "hono";
import { catalogModel, effortProblem } from "@pi-agent/schemas";
import { BLOCKING_KINDS } from "@pi-agent/runtime-sessions";
import { scanAgentScheduledTasks } from "../agent-calendar.js";
import type { ServerDiagnostics } from "../diagnostics/server-diagnostics.js";
import { boardById, boardOfTask, isBoardId } from "./boards.js";
import type { IntakeItem, IntakeSource } from "./intake.js";
import { UI_RULING_REASON_LABEL, type TaskRef, type UiRulingReason } from "./store.js";
import { SELF_HEAL_LAYERS, layerById, layerOfTask } from "./layers.js";
import { MAX_CLEANUP_ITEMS } from "./disk-cleanup.js";
import { SelfHealError } from "./service.js";
import { WatchInputError, type WatchSpec } from "./effect-watch.js";

/** 部署前界面检查里会阻断的问题类型；只有这些能判「不用修」（提示类本来就不拦）。 */
const POLISH_RULING_KINDS = new Set<string>(BLOCKING_KINDS);

/** 归到某个板块的夜间任务（来源与 Agent 日历是同一份清单）。 */
const scheduledTasks = () => { try { return scanAgentScheduledTasks().tasks; } catch { return []; } };
export const tasksOfBoard = (board: string) => scheduledTasks().filter((t) => boardOfTask(t.id) === board)
  .map((t) => ({ id: t.id, name: t.name, schedule: t.schedule, status: t.status, description: t.description, layer: layerOfTask(t) ?? null }));

/**
 * 页面上「定时任务」一栏用的清单：定时任务、它归的板块、它归的自愈层、频率，一次给全。
 * 自愈是唯一入口（原来是单独一页），所以归属板块和分层也一起下发，页面不用再猜。
 */
const taskList = () => scheduledTasks().map((t) => {
  const board = boardOfTask(t.id);
  const layer = layerOfTask(t);
  return {
    id: t.id, app: t.app, scene: t.scene, name: t.name, schedule: t.schedule, status: t.status,
    description: t.description, board, boardName: boardById(board)?.name ?? board,
    layer: layer ?? null, layerName: layer ? layerById(layer)?.name ?? layer : null
  };
});

/**
 * 分层清单：六层的定义（职责 / 触发 / 门槛 / 产出）+ 归到这一层的任务 id + 还没接上的能力。
 * 层的顺序与文案只在 layers.ts 写一次，页面照着渲染，加一层不用改前端。
 */
const layerList = (tasks: Array<{ id: string; layer: string | null }>) => SELF_HEAL_LAYERS.map((l) => ({
  id: l.id, name: l.name, goal: l.goal, trigger: l.trigger, gate: l.gate, report: l.report,
  planned: l.planned, taskIds: tasks.filter((t) => t.layer === l.id).map((t) => t.id)
}));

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
    // 页面入口带上「现在有没有要处理的」（只读、缓存 60 秒）；正在跑时用上次判定的快照，不增负担；
    // 已有 15 分钟内快照时立刻返回并在后台异步刷新（stale-while-revalidate），避免缓存超期后把首页和同进程请求堵住
    let pending: unknown = null;
    if (!s.isRunning()) {
      const peek = s.peekPending?.();
      if (peek) {
        pending = peek.value;
        if (peek.stale) void s.pending({ fresh: true }).catch(() => null);
      } else {
        pending = await s.pending().catch(() => null);
      }
    }
    const tasks = taskList();
    // 没归到任何一层的任务单独列出来：不硬塞进某一层，页面也不会把它丢掉。
    const unlayered = tasks.filter((t) => !t.layer).map((t) => t.id);
    return c.json({
      ...overview,
      pending: pending ?? overview.pending ?? null,
      boards: overview.boards.map((b) => ({ ...b, taskCount: tasks.filter((t) => boardOfTask(t.id) === b.id).length })),
      tasks,
      layers: layerList(tasks),
      unlayeredTaskIds: unlayered
    });
  });
  app.get("/api/self-heal/pending", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    await s.reconcile({ light: true });
    await s.refreshDeploy();
    return c.json(s.pendingDecisions());
  });
  app.get("/api/self-heal/daily-reports", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    return c.json({ reports: s.dailyReports(), budget: s.budget() });
  });
  app.get("/api/self-heal/budget", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    return c.json({ budget: s.budget() });
  });
  app.put("/api/self-heal/budget", async (c) => {
    const s = service(); if (!s) return off(c);
    const b = await body(c);
    const patch: Record<string, number> = {};
    for (const k of ["usdPerDay", "sessionsPerDay", "quotaReservePct"] as const) {
      if (b[k] === undefined) continue;
      const v = Number(b[k]);
      if (!Number.isFinite(v)) return c.json({ error: `${k} 必须是数字`, code: "BAD_BUDGET" }, 400);
      patch[k] = v;
    }
    s.setBudgetSettings(patch);
    return c.json({ budget: s.budget() });
  });
  app.get("/api/self-heal/host-guard", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const snap = s.hostGuardSnapshot();
    return snap ? c.json(snap) : c.json({ error: "主机与硬盘守护没有接上", code: "SELF_HEAL_HOST_GUARD_OFF" }, 404);
  });
  app.post("/api/self-heal/host-guard/check", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const snap = await s.runHostGuardCheck("manual");
    return snap ? c.json({ ok: true, hostGuard: snap }) : c.json({ error: "主机与硬盘守护没有接上", code: "SELF_HEAL_HOST_GUARD_OFF" }, 404);
  });
  app.post("/api/self-heal/host-guard/cleanup/scan", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const plan = await service()?.scanDiskCleanup();
    return plan ? c.json(plan) : off(c);
  });
  app.post("/api/self-heal/host-guard/cleanup/apply", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const { ids, confirm } = await body(c);
    if (confirm !== true || !Array.isArray(ids) || !ids.length || ids.length > MAX_CLEANUP_ITEMS
        || ids.some(id => typeof id !== "string") || new Set(ids).size !== ids.length) {
      return c.json({ error: "请勾选并确认要清理的项目" }, 400);
    }
    const result = await s.applyDiskCleanup(ids);
    return result ? c.json(result) : c.json({ error: "清单已失效或主机正忙，请重新扫描" }, 409);
  });
  app.get("/api/self-heal/watches", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const v = s.watchViews();
    return v ? c.json(v) : c.json({ error: "效果观察没有接上", code: "SELF_HEAL_WATCH_OFF" }, 404);
  });
  app.post("/api/self-heal/watches", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    try { return c.json({ ok: true, watch: s.addWatch(await body(c) as unknown as WatchSpec) }, 201); }
    catch (e) {
      if (e instanceof WatchInputError) return c.json({ error: e.message, code: "SELF_HEAL_WATCH_INPUT" }, 400);
      return fail(c, e);
    }
  });
  app.post("/api/self-heal/watches/:id/close", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const b = await body(c);
    try { return c.json({ ok: true, watch: s.closeWatch(c.req.param("id"), typeof b["reason"] === "string" ? b["reason"] : "") }); }
    catch (e) { return fail(c, e); }
  });
  app.get("/api/self-heal/metrics", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const snap = s.metricsSnapshot();
    return snap ? c.json(snap) : c.json({ error: "指标自愈没有接上", code: "SELF_HEAL_METRICS_OFF" }, 404);
  });
  app.post("/api/self-heal/metrics/check", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const b = await body(c);
    const r = await s.startMetricCheck({ reason: "manual", ...(b["force"] === true ? { force: true } : {}) });
    if ("skipped" in r) {
      return r.skipped === "nothing-pending"
        ? c.json({ ok: false, skipped: r.skipped, detail: r.detail })
        : c.json({ error: r.detail, code: "SELF_HEAL_RUNNING" }, 409);
    }
    void r.done.catch((e) => diagnostics?.store.noteError(e));
    return c.json({ ok: true, started: true, runId: r.id }, 202);
  });
  app.get("/api/diagnostics/metric-alerts/:id", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const bundle = s.readMetricBundle(c.req.param("id"));
    return bundle ? c.json(bundle) : c.json({ error: "没有这个指标证据包", code: "METRIC_ALERT_NOT_FOUND" }, 404);
  });
  app.get("/api/self-heal/rounds/:runId", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    try { await s.reconcile({ light: true }); await s.refreshDeploy(); return c.json(s.roundDetail(c.req.param("runId"))); }
    catch (e) { return fail(c, e); }
  });
  app.get("/api/self-heal/boards/:id", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const id = c.req.param("id");
    if (!isBoardId(id)) return c.json({ error: "没有这个板块", code: "BOARD_NOT_FOUND" }, 404);
    await s.reconcile({ light: true });
    await s.refreshDeploy();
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
  /**
   * 定时任务投递一条候选：独立进程（每晚全部测试这类）不再自己建待办，只报「失败 / 没按时完成」，
   * 由自愈按板块归类、判收益、决定自动修还是交给人。同一任务同一去重键只留最新一条。
   */
  app.post("/api/self-heal/intake", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const b = await body(c);
    const text = (k: string, max: number) => typeof b[k] === "string" ? (b[k] as string).trim().slice(0, max) : "";
    const taskId = text("taskId", 100);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,99}$/.test(taskId)) return c.json({ error: "taskId 不合法", code: "SELF_HEAL_INTAKE_INPUT" }, 400);
    const key = text("key", 200), title = text("title", 200), reason = text("reason", 2000);
    if (key.length < 2 || !title) return c.json({ error: "投递需要 key 与 title", code: "SELF_HEAL_INTAKE_INPUT" }, 400);
    const board = typeof b["board"] === "string" && isBoardId(b["board"]) ? b["board"] : boardOfTask(taskId);
    const verdict = b["verdict"] === "skip" || b["verdict"] === "unsure" ? b["verdict"] : "do";
    const confidence = b["confidence"] === "high" || b["confidence"] === "low" ? b["confidence"] : "medium";
    const raw = (b["impact"] && typeof b["impact"] === "object" ? b["impact"] : {}) as Record<string, unknown>;
    const occurrences = typeof raw["occurrences"] === "number" && Number.isFinite(raw["occurrences"]) && raw["occurrences"] >= 0 ? Math.floor(raw["occurrences"]) : undefined;
    const impact = occurrences === undefined ? undefined : {
      occurrences,
      ...(typeof raw["firstSeen"] === "string" ? { firstSeen: raw["firstSeen"].slice(0, 40) } : {}),
      ...(typeof raw["lastSeen"] === "string" ? { lastSeen: raw["lastSeen"].slice(0, 40) } : {})
    };
    const refTypes: ReadonlyArray<TaskRef["type"]> = ["note", "session", "commit", "notice", "evaluation"];
    const refs = (Array.isArray(b["refs"]) ? b["refs"] : []).flatMap((r): Array<Omit<TaskRef, "id" | "at">> => {
      if (!r || typeof r !== "object") return [];
      const v = r as Record<string, unknown>;
      const type = refTypes.includes(v["type"] as TaskRef["type"]) ? v["type"] as TaskRef["type"] : "notice";
      const label = typeof v["label"] === "string" ? v["label"].trim().slice(0, 200) : "";
      if (!label) return [];
      return [{ type, label,
        ...(typeof v["ref"] === "string" ? { ref: v["ref"].slice(0, 200) } : {}),
        ...(typeof v["href"] === "string" && /^[/#]/.test(v["href"]) ? { href: v["href"].slice(0, 300) } : {}) }];
    }).slice(0, 10);
    const analysis = (Array.isArray(b["analysis"]) ? b["analysis"] : [])
      .flatMap((x) => typeof x === "string" && x.trim() ? [x.trim().slice(0, 500)] : []).slice(0, 20);
    const entry = s.store.addInbound({
      at: new Date().toISOString(), taskId,
      item: {
        board, source: "task" as IntakeSource, key, title, verdict, confidence, reason: reason || title,
        ...(b["requireDeployConfirm"] === true ? { requireDeployConfirm: true } : {}),
        ...(impact ? { impact } : {}),
        plan: {
          title, rootCause: text("rootCause", 500) || "定时任务报告失败，根因待分析", impact: text("impactText", 500),
          proposal: [text("proposal", 500) || "读失败日志与门禁输出，定位根因后修复"],
          benefit: "", cost: "", risk: "", acceptance: ["门禁 / 回归全绿"]
        },
        analysis: analysis.length ? analysis : [`定时任务 ${taskId} 投递`, ...(reason ? [`报告：${reason.split("\n")[0]}`] : [])],
        ...(refs.length ? { refs } : {})
      }
    });
    return c.json({ accepted: true, taskId, key, board: entry.item.board, inbound: s.store.inboundItems().length }, 201);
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
  app.get("/api/self-heal/polish-rulings", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    return c.json({ rulings: s.store.uiRulings().filter((r) => r.source === "polish") });
  });
  app.post("/api/self-heal/polish-rulings", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const b = await body(c);
    const str = (k: string, max: number): string => typeof b[k] === "string" ? (b[k] as string).trim().slice(0, max) : "";
    const appId = str("appId", 60), route = str("route", 200), kind = str("kind", 40), element = str("element", 200), detail = str("detail", 200);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(appId) || !route || !POLISH_RULING_KINDS.has(kind) || !element)
      return c.json({ error: "要有应用、页面、问题类型和元素", code: "POLISH_RULING_INPUT" }, 400);
    const reason = b["reason"];
    if (reason !== undefined && reason !== "" && !(typeof reason === "string" && reason in UI_RULING_REASON_LABEL)) return c.json({ error: "reason 不合法", code: "POLISH_RULING_INPUT" }, 400);
    const sessionId = str("platformSessionId", 80);
    return c.json({ ruling: s.addPolishRuling({ appId, route, kind, element, detail: detail || element, ...(reason ? { reason: reason as UiRulingReason } : {}), ...(str("note", 120) ? { note: str("note", 120) } : {}), ...(sessionId ? { platformSessionId: sessionId } : {}) }) }, 201);
  });
  app.delete("/api/self-heal/ui-rulings/:id", (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    return s.removeUiRuling(c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "没有这条界面裁定", code: "UI_RULING_NOT_FOUND" }, 404);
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
  app.post("/api/self-heal/findings/:id/preview", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    try { return c.json({ finding: await s.retryUiPreview(c.req.param("id")) }); }
    catch (e) { return fail(c, e); }
  });
  app.get("/api/self-heal/findings/:id/preview/:index/:phase", (c) => {
    c.header("Cache-Control", "private, no-store");
    c.header("X-Content-Type-Options", "nosniff");
    const s = service(); if (!s) return off(c);
    const phase = c.req.param("phase"), index = c.req.param("index");
    if (!/^(0|[1-9]\d?)$/.test(index) || (phase !== "before" && phase !== "after")) return c.notFound();
    const data = s.uiPreviewImage(c.req.param("id"), Number(index), phase);
    if (!data) return c.notFound();
    c.header("Content-Type", "image/png");
    return c.body(new Uint8Array(data));
  });
  app.post("/api/self-heal/findings/:id/acceptance", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    try { return c.json({ finding: await s.retryUiAcceptance(c.req.param("id")) }); }
    catch (e) { return fail(c, e); }
  });
  app.get("/api/self-heal/findings/:id/acceptance/:index/:phase", (c) => {
    c.header("Cache-Control", "private, no-store");
    c.header("X-Content-Type-Options", "nosniff");
    const s = service(); if (!s) return off(c);
    const phase = c.req.param("phase"), index = c.req.param("index");
    if (!/^(0|[1-9]\d?)$/.test(index) || (phase !== "before" && phase !== "after")) return c.notFound();
    const data = s.uiAcceptanceImage(c.req.param("id"), Number(index), phase);
    if (!data) return c.notFound();
    c.header("Content-Type", "image/png");
    return c.body(new Uint8Array(data));
  });
  app.post("/api/self-heal/findings/:id/decision", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const b = await body(c);
    if (b["decision"] !== "approve" && b["decision"] !== "reject") return c.json({ error: "decision 只能是 approve 或 reject", code: "SELF_HEAL_DECISION_INPUT" }, 400);
    const reason = b["reason"];
    if (reason !== undefined && !(typeof reason === "string" && reason in UI_RULING_REASON_LABEL)) return c.json({ error: "reason 不合法", code: "SELF_HEAL_DECISION_INPUT" }, 400);
    const note = typeof b["note"] === "string" ? b["note"] : undefined;
    try { return c.json({ finding: await s.decide(c.req.param("id"), b["decision"], { ...(reason ? { reason: reason as UiRulingReason } : {}), ...(note ? { note } : {}) }) }); }
    catch (e) { return fail(c, e); }
  });
  app.post("/api/self-heal/findings/decisions", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    const b = await body(c);
    if (b["decision"] !== "reject" && b["decision"] !== "approve") return c.json({ error: "decision 只能是 approve 或 reject", code: "SELF_HEAL_DECISION_INPUT" }, 400);
    const ids = b["ids"];
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every((x) => typeof x === "string" && x)) return c.json({ error: "ids 要给 1 到 200 条结论编号", code: "SELF_HEAL_DECISION_INPUT" }, 400);
    const reason = b["reason"];
    if (reason !== undefined && !(typeof reason === "string" && reason in UI_RULING_REASON_LABEL)) return c.json({ error: "reason 不合法", code: "SELF_HEAL_DECISION_INPUT" }, 400);
    const note = typeof b["note"] === "string" ? b["note"] : undefined;
    try { return c.json(await (b["decision"] === "approve" ? s.approveMany(ids as string[]) : s.rejectMany(ids as string[], { ...(reason ? { reason: reason as UiRulingReason } : {}), ...(note ? { note } : {}) }))); }
    catch (e) { return fail(c, e); }
  });
  app.post("/api/self-heal/findings/:id/deploy", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const s = service(); if (!s) return off(c);
    try { return c.json({ finding: await s.confirmDeploy(c.req.param("id")) }); }
    catch (e) { return fail(c, e); }
  });
}
