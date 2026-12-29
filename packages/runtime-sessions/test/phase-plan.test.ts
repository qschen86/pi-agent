import { captureConfirmedPlan, confirmedRows, repairHistoricalPlan, restoreConfirmedTitles } from "../src/phase-confirmation.js";
import { originOf, webUserOrigin } from "../src/message-origin.js";
import type { ProjectedEvent, SessionBinding } from "../src/types.js";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelInvocationPort, ModelResponse, RoleModelConfig } from "@pi-agent/model-port";
import { RuntimeSessionManager } from "../src/manager.js";
import {
  PHASE_PLAN_POLICY_VERSION,
  applyDeploymentEventToPhasePlan,
  applyManualPhaseEdit,
  applyPhasePlanPatches,
  formatPhasePlanForPrompt,
  nextActivePhase,
  phasePatchPrompt,
  phasePlanQuickReplyContext,
  phasePlanStats,
  shouldAttemptPhasePlanCreate
} from "../src/phase-plan.js";
// 命名空间导入：旧实现没有 settleUndeployablePhases 时按断言失败，而不是加载报错
import * as phasePlanModule from "../src/phase-plan.js";
import type { SessionPhasePlan } from "../src/phase-plan.js";
import { quickReplyPrompt, withDeploymentPriority, withPhasePlanGuard } from "../src/quick-replies.js";
import type { QuickReplyResult } from "../src/quick-replies.js";
import { FakeDriver, ev, tick, until } from "./fake-driver.js";

const usage = { input: 100, output: 20, reasoning: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 120 };
const jsonRes = (data: unknown): ModelResponse => ({ text: JSON.stringify(data), model: "deepseek-flash", durationMs: 1, usage });
const titleReply: ModelResponse = jsonRes({ title: "阶段计划测试", description: "d" });

function samplePlan(overrides: Partial<SessionPhasePlan> = {}): SessionPhasePlan {
  return {
    version: 1,
    goal: "记忆升级为 harness",
    phases: [
      { id: "p1", title: "第一步：台账与首页", status: "done", sourceTurnNo: 1, updatedTurnNo: 2 },
      { id: "p2", title: "第二步：修消费", status: "ready_to_deploy", sourceTurnNo: 1, updatedTurnNo: 3 },
      { id: "p3", title: "第三步：分流与移交", status: "pending", sourceTurnNo: 1, updatedTurnNo: 1 }
    ],
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
    sourceTurnNo: 1,
    policyVersion: PHASE_PLAN_POLICY_VERSION,
    ...overrides
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("phase-plan core rules", () => {
  it("用户确认按计划继续时识别前文任务表格，普通表格和自动轮不建账", () => {
    const prevAssistantText = "剩余任务：\n| 工作 | 验收 |\n| --- | --- |\n| 卡片渲染 | 浏览器验收 |\n| 数据接入 | 接口回归 |\n| 发布 | 上线验证 |";
    const input = { userTurn: true, userText: "那你按计划继续", prevAssistantText, assistantText: "收到，开始处理卡片。" };
    expect(shouldAttemptPhasePlanCreate(input)).toBe(true);
    expect(shouldAttemptPhasePlanCreate({ ...input, userText: "解释一下表格" })).toBe(false);
    expect(shouldAttemptPhasePlanCreate({ ...input, userTurn: false })).toBe(false);
    expect(shouldAttemptPhasePlanCreate({ ...input, prevAssistantText: "只有一个任务" })).toBe(false);
  });

  it("无计划时手动添加不建账，已有计划仍可追加阶段", () => {
    expect(applyManualPhaseEdit(undefined, { action: "add", title: "卡片渲染" }, { turnNo: 3 })).toBeUndefined();
    expect(applyManualPhaseEdit(undefined, { action: "add", title: " " })).toBeUndefined();
    expect(applyManualPhaseEdit(undefined, { action: "add", title: "子项", parentId: "missing" })).toBeUndefined();
    const plan = samplePlan();
    const next = applyManualPhaseEdit(plan, { action: "add", title: "数据接入" });
    expect(next?.phases.map(p => p.title)).toEqual(["第一步：台账与首页", "第二步：修消费", "第三步：分流与移交", "数据接入"]);
    expect(next?.version).toBe(2);
  });

  it("pre-filter skips normal Q&A, pure A/B choice, and non-user turns", () => {
    expect(shouldAttemptPhasePlanCreate({
      userTurn: true,
      userText: "修复一下按钮对齐问题",
      assistantText: "已修好按钮对齐并跑完测试。"
    })).toBe(false);

    expect(shouldAttemptPhasePlanCreate({
      userTurn: true,
      userText: "选方案 A",
      prevAssistantText: "方案 A：轻量卡片\n方案 B：平铺列表\n1. 方案 A（推荐）\n2. 方案 B",
      assistantText: "好的，按方案 A 实现。"
    })).toBe(false);

    expect(shouldAttemptPhasePlanCreate({
      userTurn: false,
      userText: "按顺序全做第一阶段和第二阶段",
      assistantText: "已开始第一阶段。"
    })).toBe(false);

    expect(shouldAttemptPhasePlanCreate({
      userTurn: true,
      userText: "按照顺序全做",
      prevAssistantText: "优化拆三步：\n1. 台账与指标\n2. 修消费\n3. 分流与移交",
      assistantText: "收到，先启动第一步：台账与指标。"
    })).toBe(true);
  });

  it("hard-locks undeployed code and failed turns from marking done, and blocks structural mutations on non-user turns", () => {
    const plan = samplePlan({
      phases: [
        { id: "p1", title: "第一步：台账", status: "in_progress" },
        { id: "p2", title: "第二步：修消费", status: "pending" },
        { id: "p3", title: "第三步：分流", status: "pending" }
      ]
    });

    // 未部署代码改动：模型想标 done，代码硬降级为 ready_to_deploy
    const r1 = applyPhasePlanPatches(plan, [
      { action: "set_status", id: "p1", status: "done", evidence: "代码已写完并提交", codeChanged: true }
    ], {
      turnNo: 2, userTurn: true, userText: "开始第一步", hasUndeployedCode: true, turnFailedOrInterrupted: false, now: "2026-12-14T01:00:00.000Z"
    });
    expect(r1.changed).toBe(true);
    expect(r1.plan.phases[0]!.status).toBe("ready_to_deploy");

    // 失败/中断轮：不允许标 done
    const rFail = applyPhasePlanPatches(plan, [
      { action: "set_status", id: "p1", status: "done", evidence: "做完了" }
    ], {
      turnNo: 2, userTurn: true, userText: "继续", hasUndeployedCode: false, turnFailedOrInterrupted: true, now: "2026-12-14T01:00:00.000Z"
    });
    expect(rFail.changed).toBe(false);
    expect(rFail.plan.phases[0]!.status).toBe("in_progress");

    // 平台自动补救轮（userTurn=false）：禁止 split / append / defer / skip / handed_off
    const rAuto = applyPhasePlanPatches(plan, [
      { action: "defer", id: "p3", evidence: "先不做" },
      { action: "append", title: "临时修冲突", status: "in_progress" },
      { action: "split", id: "p2", children: [{ title: "2A" }, { title: "2B" }] }
    ], {
      turnNo: 3, userTurn: false, userText: "", hasUndeployedCode: false, turnFailedOrInterrupted: false, now: "2026-12-14T01:05:00.000Z"
    });
    expect(rAuto.changed).toBe(false);
    expect(rAuto.plan.phases).toHaveLength(3);
    expect(rAuto.plan.phases[2]!.status).toBe("pending");
  });

  it("只做完一部分、回复说要等别的做完再一起上线时，不标待部署；直说可以部署时照常", () => {
    const plan = samplePlan({
      phases: [
        { id: "p1", title: "代理脱敏失败不发原文", status: "done" },
        { id: "p2", title: "门禁故障阻断与授权绕过", status: "pending", note: "A2+A3+N1，待①部署后开始" }
      ]
    });
    const ctx = { turnNo: 7, userTurn: true, userText: "先改后端。", hasUndeployedCode: true, turnFailedOrInterrupted: false, now: "2026-12-15T11:35:00.000Z" };
    // 线上真实回复（rt-e22cd1ccc38c4efa 第 7 轮）：后端提交了，前端卡片还没做
    const partial = applyPhasePlanPatches(plan, [
      { action: "set_status", id: "p2", status: "ready_to_deploy", evidence: "②的后端改完并提交了（f31c73a32），还没部署", note: "后端已提交，部署卡片待做" }
    ], { ...ctx, assistantText: "②的后端改完并提交了（`f31c73a32`），**还没部署**。我建议等部署卡片上的授权按钮做好后一起上线，原因见下面。" });
    expect(partial.plan.phases[1]!.status).toBe("in_progress");
    expect(partial.plan.phases[1]!.note).toBe("后端已提交，部署卡片待做");

    const whole = applyPhasePlanPatches(plan, [
      { action: "set_status", id: "p2", status: "ready_to_deploy", evidence: "已提交" }
    ], { ...ctx, assistantText: "②已经修好并提交，还没部署。现在用 --when-idle 登记部署吗？" });
    expect(whole.plan.phases[1]!.status).toBe("ready_to_deploy");
  });

  it("增量更新提示词带上各阶段备注，并要求只做完一部分时标进行中", () => {
    const prompt = phasePatchPrompt({
      plan: samplePlan({ phases: [{ id: "p2", title: "门禁故障阻断与授权绕过", status: "pending", note: "待①部署后开始" }] }),
      userTurn: true, user: "先改后端", assistant: "后端改完了", hasUndeployedCode: true, turnFailedOrInterrupted: false
    });
    expect(prompt).toContain("待①部署后开始");
    expect(prompt).toContain("只做完一部分");
  });

  it("supports split into 2A/2B/2C without losing sibling phases and rolls up parent status", () => {
    const plan = samplePlan({
      phases: [
        { id: "p1", title: "第一步", status: "done" },
        { id: "p2", title: "第二步：修消费", status: "in_progress" },
        { id: "p3", title: "第三步：分流", status: "pending" }
      ]
    });

    const split = applyPhasePlanPatches(plan, [
      {
        action: "split",
        id: "p2",
        evidence: "分 2A→2B→2C 三批上线",
        children: [
          { title: "2A 注入与拆分", status: "ready_to_deploy" },
          { title: "2B 观察期与修复", status: "pending" },
          { title: "2C 界面补齐", status: "pending" }
        ]
      }
    ], {
      turnNo: 4, userTurn: true, userText: "分 2A→2B→2C 推进", hasUndeployedCode: true, turnFailedOrInterrupted: false, now: "2026-12-14T02:00:00.000Z"
    });
    expect(split.plan.phases).toHaveLength(3);
    expect(split.plan.phases[1]!.children).toHaveLength(3);
    expect(split.plan.phases[1]!.status).toBe("ready_to_deploy");
    expect(split.plan.phases[2]!.title).toBe("第三步：分流");

    // 确定性部署上线：2A ready_to_deploy -> done；父节点 p2 仍有 pending 子项故自动汇总为 in_progress
    const deployed = applyDeploymentEventToPhasePlan(split.plan, "success", { turnNo: 4, now: "2026-12-14T02:10:00.000Z" });
    expect(deployed.changed).toBe(true);
    expect(deployed.plan.phases[1]!.children![0]!.status).toBe("done");
    expect(deployed.plan.phases[1]!.status).toBe("in_progress");
    expect(nextActivePhase(deployed.plan)?.title).toBe("2B 观察期与修复");
  });

  it("respects awaitingFollowUp on deploy success and locks back to in_progress on deploy failure", () => {
    const plan = samplePlan();
    const wait = applyDeploymentEventToPhasePlan(plan, "success", { awaitingFollowUp: true });
    expect(wait.changed).toBe(false);
    expect(wait.plan.phases[1]!.status).toBe("ready_to_deploy");

    const failed = applyDeploymentEventToPhasePlan(plan, "failed");
    expect(failed.changed).toBe(true);
    expect(failed.plan.phases[1]!.status).toBe("in_progress");

    const ok = applyDeploymentEventToPhasePlan(plan, "success");
    expect(ok.changed).toBe(true);
    expect(ok.plan.phases[1]!.status).toBe("done");
  });

  it("protects manualLock overrides from LLM patches", () => {
    const plan = samplePlan();
    const edited = applyManualPhaseEdit(plan, { action: "set-status", phaseId: "p3", status: "deferred" }, { turnNo: 5 })!;
    expect(edited.phases[2]!.status).toBe("deferred");
    expect(edited.phases[2]!.manualLock).toBe(true);
    expect(phasePlanStats(edited).remaining).toBe(1); // p2 ready_to_deploy

    const patched = applyPhasePlanPatches(edited, [
      { action: "set_status", id: "p3", status: "in_progress", evidence: "模型误改" }
    ], {
      turnNo: 6, userTurn: true, userText: "继续", hasUndeployedCode: false, turnFailedOrInterrupted: false, now: "2026-12-14T03:00:00.000Z"
    });
    expect(patched.plan.phases[2]!.status).toBe("deferred");
  });

  it("guards quick replies when side quest drops next phase, and prioritizes next phase on mid-project deploy success", () => {
    const plan = samplePlan({
      phases: [
        { id: "p1", title: "第一步：台账与首页", status: "done" },
        { id: "p2", title: "第二步：修消费", status: "done" },
        { id: "p3", title: "第三步：分流与移交", status: "pending" }
      ]
    });

    // 真实案例复现（续6 T3）：支线给了 3 条选项把第三步挤掉 -> 保底替换掉「归档会话」
    const sideQuest: QuickReplyResult = {
      state: "ready",
      eventKey: "e1",
      replies: [
        { label: "修告警口径", text: "修复重提告警口径" },
        { label: "顺带补取证项", text: "补原生 App 取证项" },
        { label: "归档会话", text: "归档这个会话。", action: "archive" }
      ]
    };
    const guarded = withPhasePlanGuard(sideQuest, plan);
    expect(guarded.replies).toHaveLength(3);
    expect(guarded.replies.some((r) => r.phaseId === "p3" && r.label.includes("第三步"))).toBe(true);
    expect(guarded.replies.some((r) => r.action === "archive")).toBe(false);

    // 互斥方案选择题（A/B/C）：不抢占槽位
    const choice: QuickReplyResult = {
      state: "ready",
      eventKey: "e2",
      replies: [
        { label: "确认方案 A", text: "采用方案 A 实现" },
        { label: "确认方案 B", text: "采用方案 B 实现" },
        { label: "调整方案稿", text: "再调整一下方案稿" }
      ]
    };
    expect(withPhasePlanGuard(choice, plan).replies).toEqual(choice.replies);

    // 口径 1：阶段性部署成功且仍有未完阶段 -> 第 1 条「继续下一阶段：...」，第 2 条「归档会话」
    const deployedMid = withDeploymentPriority(
      { state: "ready", eventKey: "e3", replies: [{ label: "看线上数据", text: "查看线上数据" }] },
      { kind: "success", eventKey: "n1", headline: "已上线：abc1234" },
      plan
    );
    expect(deployedMid.replies[0]).toMatchObject({ phaseId: "p3" });
    expect(deployedMid.replies[0]!.label).toContain("继续下一阶段：");
    expect(deployedMid.replies[1]).toMatchObject({ label: "归档会话", action: "archive" });

    // 全部阶段完成后部署成功 -> 恢复第 1 条「归档会话」
    const allDone = samplePlan({
      phases: [
        { id: "p1", title: "第一步", status: "done" },
        { id: "p2", title: "第二步", status: "done" }
      ]
    });
    const deployedEnd = withDeploymentPriority(
      { state: "ready", eventKey: "e4", replies: [] },
      { kind: "success", eventKey: "n2", headline: "已上线：def5678" },
      allDone
    );
    expect(deployedEnd.replies[0]).toMatchObject({ label: "归档会话", action: "archive" });
  });
});

/**
 * 真实案例：会话 rt-754be6964a7b47e2（2026-12-16）。
 * 第 14 轮结束时第三步已经做完、被锁成「待部署」；推荐模型拿到的上下文仍把它当未完成阶段，
 * 生成了「继续推进下一阶段：出 Pi 新运行时包并注册」，用户第 15 轮点了它，助手回「上一轮已做完，不用重做」。
 */
describe("ready-to-deploy phase is not a phase to keep advancing (rt-754be6964a7b47e2 turns 14-15)", () => {
  const plan = samplePlan({
    goal: "修复问答会话权限与 Claude 出稿审批两问题并补测，再交付 Pi 运行时",
    phases: [
      { id: "p1", title: "修复两个问题并回归", status: "done", sourceTurnNo: 10, updatedTurnNo: 12 },
      { id: "p2", title: "补测原地切换会话", status: "done", sourceTurnNo: 10, updatedTurnNo: 11 },
      { id: "p3", title: "出 Pi 新运行时包并注册", status: "ready_to_deploy", note: "新测试与两份文档已提交，工作区干净，无需部署", sourceTurnNo: 10, updatedTurnNo: 14 }
    ]
  });
  // 第 15 轮用户发出的原话就是第一条的 text（按钮名是按原话还原的）；后两条是助手第 14 轮回复里的两条建议
  const round14: QuickReplyResult = {
    state: "ready",
    eventKey: "claude:text:msg_011Ci5LrRkebGX6fjMy2vMgp:0",
    replies: [
      { label: "继续推进下一阶段", text: "继续推进下一阶段：出 Pi 新运行时包并注册。" },
      { label: "实测问答并截图", text: "我在 console.example.com 上开一个 Pi 问答会话，实测出稿和拦截并截图。" },
      { label: "高保真稿卡片上移", text: "把待确认的高保真稿卡片直接放到时间线上，不再收在「本轮结束」下面两层。" }
    ]
  };

  it("drops the reply that would restart the finished phase, and does not add it back as the next phase", () => {
    const guarded = withPhasePlanGuard(round14, plan);
    expect(guarded.replies.map((r) => r.label)).toEqual(["实测问答并截图", "高保真稿卡片上移"]);
    expect(guarded.replies.some((r) => r.phaseId)).toBe(false);
  });

  it("tells the recommendation model the phase only needs a deploy, not more work", () => {
    const ctx = phasePlanQuickReplyContext(plan)!;
    expect(ctx).toContain("只差部署上线");
    expect(ctx).toContain("主线没有还要动手推进的阶段");
    expect(ctx).not.toContain("还要动手推进的阶段：");
    const prompt = quickReplyPrompt("DONE，已提交。这次只动了测试和文档，不需要部署。", plan);
    expect(prompt).toContain("不要生成继续推进、开始或重做这些阶段的回复");
    expect(prompt).not.toContain("至少保留 1 条回复用于推进");
  });

  it("moves a deploy action to the front and keeps replies that are about deploying the phase", () => {
    const withDeploy: QuickReplyResult = {
      state: "ready",
      eventKey: "e1",
      replies: [
        { label: "实测问答并截图", text: "开一个 Pi 问答会话实测并截图。" },
        { label: "部署后继续验证", text: "部署「出 Pi 新运行时包并注册」这一阶段后继续验证线上效果。" },
        { label: "提交并部署", text: "可以，提交并在空闲时部署。", action: "deploy" }
      ]
    };
    expect(withPhasePlanGuard(withDeploy, plan).replies.map((r) => r.label)).toEqual(["提交并部署", "实测问答并截图", "部署后继续验证"]);
    // 没有要改的：原样返回（同一个对象），不让缓存和推送以为结果变了
    const untouched: QuickReplyResult = { state: "ready", eventKey: "e2", replies: round14.replies.slice(1) };
    expect(withPhasePlanGuard(untouched, plan)).toBe(untouched);
  });

  it("still guards the real next phase when another phase is waiting for deploy", () => {
    const mixed = samplePlan(); // p2 待部署、p3 待做
    const ctx = phasePlanQuickReplyContext(mixed)!;
    expect(ctx.indexOf("还要动手推进的阶段：")).toBeLessThan(ctx.indexOf("第三步：分流与移交"));
    expect(ctx.indexOf("只差部署上线")).toBeLessThan(ctx.indexOf("第二步：修消费"));
    expect(ctx).toContain("主线下一推进项：「第三步：分流与移交」");
    expect(quickReplyPrompt("本轮修了一个支线问题。", mixed)).toContain("至少保留 1 条回复用于推进");
    const guarded = withPhasePlanGuard({
      state: "ready",
      eventKey: "e3",
      replies: [
        { label: "继续第二步", text: "继续推进「第二步：修消费」。" },
        { label: "修局部细节", text: "继续修细节" }
      ]
    }, mixed);
    expect(guarded.replies.map((r) => r.label)).toEqual(["修局部细节", "继续：第三步：分流与移交"]);
    expect(guarded.replies[1]).toMatchObject({ phaseId: "p3" });
  });
});

/**
 * 同一个会话的另一半：第三步的交付物是本机注册 Pi 运行时包，不走部署；分支上只剩测试和文档的提交，
 * 平台不允许部署（RT_DEPLOY_NO_CODE）。阶段锁却按「分支有领先提交」把「已完成」降成「待部署」——到不了完成。
 * 一个阶段不用部署就做完了，就该直接标完成。
 */
describe("a phase that finishes without anything to deploy is marked done (rt-754be6964a7b47e2 turn 14)", () => {
  const before = samplePlan({
    phases: [
      { id: "p1", title: "修复两个问题并回归", status: "done" },
      { id: "p2", title: "补测原地切换会话", status: "done" },
      { id: "p3", title: "出 Pi 新运行时包并注册", status: "in_progress" }
    ]
  });
  const turn14 = { turnNo: 14, userTurn: true, userText: "确认，提交这条新测试和两份文档。", turnFailedOrInterrupted: false, now: "2026-12-16T11:41:39.000Z" };
  const done = [{ action: "set_status" as const, id: "p3", status: "done" as const, note: "新测试与两份文档已提交，工作区干净，无需部署" }];

  it("keeps done when only tests and docs are left on the branch", () => {
    // Web 层按部署门禁口径给的事实：没有有效代码 → 不锁完成
    const out = applyPhasePlanPatches(before, done, { ...turn14, hasUndeployedCode: false, nothingToDeploy: true });
    expect(out.plan.phases[2]).toMatchObject({ status: "done" });
    expect(phasePlanStats(out.plan)).toMatchObject({ done: 3, remaining: 0, allSettled: true });
  });

  it("settles a phase the model itself parked at ready_to_deploy when nothing can be deployed", () => {
    const out = applyPhasePlanPatches(before, [{ action: "set_status", id: "p3", status: "ready_to_deploy" }], { ...turn14, hasUndeployedCode: false, nothingToDeploy: true });
    expect(out.plan.phases[2]).toMatchObject({ status: "done", evidence: "没有需要上线的代码改动，无需部署", updatedTurnNo: 14 });
    // 还有有效代码没上线：照旧锁成待部署
    const locked = applyPhasePlanPatches(before, done, { ...turn14, hasUndeployedCode: true });
    expect(locked.plan.phases[2]).toMatchObject({ status: "ready_to_deploy" });
    // 本轮失败 / 中断、说了「先不部署」、人工锁定的都不自动收口
    const failed = applyPhasePlanPatches(samplePlan(), [], { ...turn14, turnFailedOrInterrupted: true, hasUndeployedCode: false, nothingToDeploy: true });
    expect(failed.plan.phases[1]).toMatchObject({ status: "ready_to_deploy" });
    const held = applyPhasePlanPatches(before, [{ action: "set_status", id: "p3", status: "ready_to_deploy" }], { ...turn14, hasUndeployedCode: false, nothingToDeploy: true, assistantText: "这部分先不部署，等第四步做完再一起上线。" });
    expect(held.plan.phases[2]).toMatchObject({ status: "in_progress" });
  });

  it("settles an already stuck plan without a new turn, leaving manual locks alone", () => {
    const stuck = samplePlan({
      version: 7,
      phases: [
        { id: "p1", title: "修复两个问题并回归", status: "done" },
        { id: "p2", title: "补测原地切换会话", status: "ready_to_deploy", manualLock: true },
        { id: "p3", title: "出 Pi 新运行时包并注册", status: "ready_to_deploy", evidence: "已提交 d7c089bf2" }
      ]
    });
    expect(typeof phasePlanModule.settleUndeployablePhases).toBe("function");
    const { settleUndeployablePhases } = phasePlanModule;
    const out = settleUndeployablePhases(stuck, { turnNo: 15, now: "2026-12-16T12:00:00.000Z" });
    expect(out.changed).toBe(true);
    expect(out.plan.version).toBe(8);
    expect(out.plan.phases[1]).toMatchObject({ status: "ready_to_deploy", manualLock: true });
    expect(out.plan.phases[2]).toMatchObject({ status: "done", evidence: "没有需要上线的代码改动，无需部署", updatedTurnNo: 15 });
    expect(stuck.phases[2]!.status).toBe("ready_to_deploy");
    const again = settleUndeployablePhases(samplePlan({ phases: [{ id: "p1", title: "第一步", status: "done" }, { id: "p2", title: "第二步", status: "pending" }] }));
    expect(again.changed).toBe(false);
  });
});

describe("RuntimeSessionManager phasePlan integration", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  let phasePlanMock: ReturnType<typeof vi.fn>;
  let quickMock: ReturnType<typeof vi.fn>;
  let port: ModelInvocationPort & { complete: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-phase-"));
    ws = join(dir, "work");
    mkdirSync(ws);
    driver = new FakeDriver("codex");
    phasePlanMock = vi.fn();
    quickMock = vi.fn(async () => jsonRes({
      replies: [
        { label: "修局部细节", text: "继续修细节" },
        { label: "查看改动", text: "查看本次改动 diff" },
        { label: "归档会话", text: "归档这个会话。", action: "archive" }
      ]
    }));
    port = {
      complete: vi.fn(async (config: RoleModelConfig) => {
        if (config.role === "phasePlan") return phasePlanMock();
        if (config.role === "quickReply") return quickMock();
        return titleReply;
      })
    };
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true, titlePort: port });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test");
    await mgr.probe("codex");
  });

  afterEach(async () => {
    mgr.shutdown();
    await tick(35);
    rmSync(dir, { recursive: true, force: true });
  });

  const proposal = "| 阶段 | 能力 | 验收 |\n|---|---|---|\n| P2.1 | 本地实时计算 | 即时更新 |\n| P2.2 | 复杂表单 | 字段联动 |\n| P2.3 | 方案对比 | 共同参数 |";
  const consent = "确认按 P2.1、P2.2、P2.3 的顺序推进，先实施 P2.1 本地实时计算。";
  const start = async (reply: string, chat = false) => {
    phasePlanMock.mockResolvedValue(jsonRes({ hasPlan: false }));
    const { session } = await mgr.create({
      idempotencyKey: randomUUID(), runtimeKind: "codex", workspace: ws, title: "交付",
      ...(chat ? { mode: "chat" as const } : {}), prompt: "有哪些交付项？", confirmedProfileVersion: mgr.profile("codex")!.checkedAt
    }, "test");
    await until(() => driver.turns.length === 1);
    driver.turns[0]!.sink.event(ev("codex:item:proposal", reply));
    driver.turns[0]!.finish({ status: "completed" });
    const id = session.platformSessionId;
    await until(() => mgr.store.binding(id)!.status === "idle");
    return id;
  };

  it("会话列表只带详情胶囊的叶子阶段进度，跟随修改和清空", async () => {
    const id = await start("收到");
    const entry = async () => (await mgr.directory({ source: "chat" })).entries.find(e => e.id === id)!;
    expect(await entry()).not.toHaveProperty("phaseProgress");
    mgr.store.updateBinding(id, b => { b.phasePlan = samplePlan({ phases: [] }); });
    expect(await entry()).not.toHaveProperty("phaseProgress");

    mgr.store.updateBinding(id, b => {
      b.phasePlan = samplePlan({ phases: [
        { id: "p1", title: "开发", status: "in_progress", children: [
          { id: "p1a", title: "实现", status: "done" },
          { id: "p1b", title: "验收", status: "waiting_confirmation" }
        ] },
        { id: "p2", title: "可选项", status: "skipped" }
      ] });
    });
    const row = await entry();
    expect(row.phaseProgress).toEqual({ done: 1, total: 3 });
    expect(row).not.toHaveProperty("phasePlan");
    mgr.editPhasePlan(id, { action: "set-status", phaseId: "p1b", status: "done" });
    expect((await entry()).phaseProgress).toEqual({ done: 2, total: 3 });
    mgr.editPhasePlan(id, { action: "clear" });
    expect(await entry()).not.toHaveProperty("phaseProgress");
  });

  it("saves confirmed definitions before execution, including a split, and keeps them across interruption and relay", async () => {
    const id = await start(proposal);
    mgr.store.updateBinding(id, b => { b.phasePlan = samplePlan({ phases: [{ id: "p4", status: "pending", title: "P2 方案设计实施" }] }); });
    const { session } = await mgr.sendTurn(id, { idempotencyKey: randomUUID(), expectedRevision: mgr.store.binding(id)!.bindingRevision, prompt: consent }, "test");
    expect(session.phasePlan?.phases[0]?.children?.map(p => p.title)).toEqual(["P2.1 本地实时计算","P2.2 复杂表单","P2.3 方案对比"]);
    expect(JSON.stringify(session.phasePlan)).toContain("字段联动");
    expect(session.phasePlan?.phases[0].childConfirmation).toEqual(consent);
    await until(() => driver.turns.length === 2);
    driver.turns[1]!.finish({ status: "interrupted" });
    await until(() => mgr.store.binding(id)!.status === "interrupted");
    const relay = await mgr.handoffSession(id, { idempotencyKey: randomUUID(), prompt: "接力", reason: "relay", relay: { runtimeKind: "codex" } }, "test");
    expect(relay.session.phasePlan?.phases).toEqual(session.phasePlan?.phases);
    await until(() => driver.turns.length === 3);
    driver.turns[2]!.finish({ status: "completed" });
  });

  it("carries all four slices into the first editable turn without waiting for any assistant response", async () => {
    const id = await start(["协议内核","通道适配","路由治理","渲染器"].map((t,i) => `${i+1}. **切片 ${i+1} · ${t}**：独立验收`).join("\n"), true);
    const { session } = await mgr.handoffSession(id, { reason: "upgrade", prompt: "这套 P1 方案和四个切片没问题，按切片 1 到 4 的顺序开始改。", idempotencyKey: randomUUID() }, "test");
    expect(session.phasePlan?.phases).toHaveLength(4);
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.prompt).toContain("当前主线");
    driver.turns[1]!.finish({ status: "completed" });
  });

  it("remembers a negative create decision across repeated reads", async () => {
    const id = await start("第一阶段是选型，第二阶段是开发");
    await mgr.ensurePhasePlan(id);
    await mgr.ensurePhasePlan(id);
    expect(phasePlanMock).toHaveBeenCalledTimes(1);
  });

  it("settles already covered code even if main did not advance", async () => {
    const id = await start("交付完成");
    mgr.store.updateBinding(id, b => { b.phasePlan = samplePlan({ lastEvaluatedEventKey: "codex:item:proposal" }); });
    mgr.setPhasePlanFactsProvider(() => ({ hasUndeployedCode: false, nothingToDeploy: true, liveSha: "a".repeat(40) }));
    expect((await mgr.ensurePhasePlan(id))?.phases[1]?.status).toBe("done");
  });

  it("settles a plan stuck at ready_to_deploy as soon as the session is opened, without another turn or model call", async () => {
    // 旧口径：分支上有领先提交就算「有未部署的代码」→ 做完的阶段被锁成待部署
    mgr.setPhasePlanFactsProvider(() => ({ hasUndeployedCode: true }));
    phasePlanMock.mockResolvedValueOnce(jsonRes({
      hasPlan: true,
      goal: "修复两问题并补测，再交付 Pi 运行时",
      phases: [
        { title: "修复两个问题并回归", status: "done" },
        { title: "出 Pi 新运行时包并注册", status: "done" }
      ]
    }));
    const { session } = await mgr.create({
      idempotencyKey: `p-${randomUUID()}`,
      runtimeKind: "codex",
      workspace: ws,
      title: "交付 Pi 运行时",
      prompt: "分两步做：\n1. 修复两个问题并回归\n2. 出 Pi 新运行时包并注册",
      confirmedProfileVersion: mgr.profile("codex")!.checkedAt
    }, "test");
    const id = session.platformSessionId;
    await until(() => driver.turns.length === 1);
    driver.turns[0]!.sink.event(ev("codex:item:a1", "DONE，已提交：新测试和两份文档都在里面。这次只动了测试和文档，不需要部署。"));
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(id)!.status === "idle");
    await mgr.finalQuickReplies(id);
    const stuck = mgr.store.binding(id)!.phasePlan!;
    expect(stuck.phases.map((p) => p.status)).toEqual(["ready_to_deploy", "ready_to_deploy"]);
    const progress = async () => (await mgr.directory({ source: "chat" })).entries.find(e => e.id === id)?.phaseProgress;
    expect(await progress()).toEqual({ done: 0, total: 2 });
    const modelCalls = phasePlanMock.mock.calls.length;

    // 还有有效代码没上线时不收口
    await mgr.finalQuickReplies(id);
    expect(mgr.store.binding(id)!.phasePlan!.version).toBe(stuck.version);

    // 部署门禁口径：分支上只剩测试和文档，部署不了 → 再打开会话（同一条回复，不发新消息）就收口
    mgr.setPhasePlanFactsProvider(() => ({ hasUndeployedCode: false, nothingToDeploy: true, undeployableLeftovers: true }));
    await mgr.finalQuickReplies(id);
    const settled = mgr.store.binding(id)!.phasePlan!;
    expect(settled.phases.map((p) => p.status)).toEqual(["done", "done"]);
    expect(settled.phases[1]).toMatchObject({ evidence: "没有需要上线的代码改动，无需部署" });
    expect(phasePlanStats(settled)).toMatchObject({ done: 2, remaining: 0, allSettled: true });
    expect(await progress()).toEqual({ done: 2, total: 2 });
    expect(phasePlanMock.mock.calls.length).toBe(modelCalls);
  });

  it("creates phasePlan, guards quickReplies, keeps warm-turn roleInstructions unchanged, advances on deploy, inherits across handoff, and reinjects once after compaction", async () => {
    mgr.setPhasePlanFactsProvider(() => ({ hasUndeployedCode: true }));
    phasePlanMock.mockResolvedValueOnce(jsonRes({
      hasPlan: true,
      goal: "设计 harness 升级",
      phases: [
        { title: "第一步：评审降噪", status: "done" },
        { title: "第二步：标杆页", status: "pending" },
        { title: "第三步：自动升格", status: "pending" }
      ]
    }));

    const { session } = await mgr.create({
      idempotencyKey: `p-${randomUUID()}`,
      runtimeKind: "codex",
      workspace: ws,
      title: "设计 harness 升级",
      prompt: "按顺序全做三步：\n1. 评审降噪\n2. 标杆页\n3. 自动升格",
      confirmedProfileVersion: mgr.profile("codex")!.checkedAt
    }, "test");
    const id = session.platformSessionId;
    await until(() => driver.turns.length === 1);
    const t1 = driver.turns[0]!;
    t1.sink.event(ev("codex:item:a1", "第一步评审降噪代码已写好并提交，尚未部署。"));
    t1.finish({ status: "completed" });
    await until(() => mgr.store.binding(id)!.status === "idle");

    const qr1 = await mgr.finalQuickReplies(id);
    const b1 = mgr.store.binding(id)!;
    // 未部署代码硬锁：第一步被降级为 ready_to_deploy，不会误标 done
    expect(b1.phasePlan?.phases[0]!.status).toBe("ready_to_deploy");
    // 推荐保底把「第二步：标杆页」塞进了前 3 条
    expect(qr1.replies.some((r) => r.phaseId === "p2")).toBe(true);

    // 平台部署成功通知 -> 第一步确定性推进为 done，推荐第 1 条变为「继续下一阶段：第二步：标杆页」，第 2 条为「归档会话」
    mgr.recordSystemNotice(id, { idempotencyKey: "deploy-when-idle-req1", text: "[pi-agent 自动部署通知] 已上线：abc1234（第一步上线）" }, "system:deploy");
    const bAfterDeploy = mgr.store.binding(id)!;
    expect(bAfterDeploy.phasePlan?.phases[0]!.status).toBe("done");
    expect(bAfterDeploy.quickReplies?.replies[0]?.phaseId).toBe("p2");
    expect(bAfterDeploy.quickReplies?.replies[0]?.label).toContain("继续下一阶段：");
    expect(bAfterDeploy.quickReplies?.replies[1]).toMatchObject({ label: "归档会话", action: "archive" });

    // 热续聊只同步当前主线，保持角色和历史前缀不变
    const roleBefore = t1.args.roleInstructions;
    phasePlanMock.mockResolvedValueOnce(jsonRes({ patches: [] }));
    await mgr.sendTurn(id, { idempotencyKey: `t2-${randomUUID()}`, expectedRevision: bAfterDeploy.bindingRevision, prompt: "先查一下日志" }, "test");
    await until(() => driver.turns.length === 2);
    const t2 = driver.turns[1]!;
    expect(t2.args.prompt).toContain("当前主线");
    expect(t2.args.roleInstructions).toBe(roleBefore);
    expect(t2.args.prompt).not.toContain("【项目阶段进度");
    // 模拟本轮发生了上下文压缩
    t2.sink.event({ key: "codex:compact:2", kind: "compaction", source: "stream", parserVersion: "test", availability: "recorded", compaction: { phase: "end" } });
    t2.sink.event(ev("codex:item:a2", "日志查完了。"));
    t2.finish({ status: "completed" });
    await until(() => mgr.store.binding(id)!.status === "idle");

    // 压缩后的下一轮（第 3 轮）：自动重注一次精简阶段表
    const b2 = mgr.store.binding(id)!;
    phasePlanMock.mockResolvedValueOnce(jsonRes({ patches: [] }));
    await mgr.sendTurn(id, { idempotencyKey: `t3-${randomUUID()}`, expectedRevision: b2.bindingRevision, prompt: "继续推进" }, "test");
    await until(() => driver.turns.length === 3);
    const t3 = driver.turns[2]!;
    expect(t3.args.prompt).toContain("【项目阶段进度（上下文压缩后同步");
    expect(t3.args.prompt).toContain("第二步：标杆页");
    t3.sink.event(ev("codex:item:a3", "好的，正在做第二步。"));
    t3.finish({ status: "completed" });
    await until(() => mgr.store.binding(id)!.status === "idle");

    // 压缩后重注只触发一次：第 4 轮不再重复注入
    const b3 = mgr.store.binding(id)!;
    phasePlanMock.mockResolvedValueOnce(jsonRes({ patches: [] }));
    await mgr.sendTurn(id, { idempotencyKey: `t4-${randomUUID()}`, expectedRevision: b3.bindingRevision, prompt: "看下进度" }, "test");
    await until(() => driver.turns.length === 4);
    const t4 = driver.turns[3]!;
    expect(t4.args.prompt).not.toContain("【项目阶段进度");
    t4.sink.event(ev("codex:item:a4", "第二步进行中。"));
    t4.finish({ status: "completed" });
    await until(() => mgr.store.binding(id)!.status === "idle");

    // 跨会话接续 / 接力：新会话完整继承 phasePlan 并在首轮前言透传阶段进度
    const handed = await mgr.handoffSession(id, {
      idempotencyKey: `hf-${randomUUID()}`,
      prompt: "接着做第二步",
      reason: "relay",
      relay: { runtimeKind: "codex" }
    }, "test");
    await until(() => driver.turns.length === 5);
    const t5 = driver.turns[4]!;
    expect(handed.session.phasePlan?.phases).toHaveLength(3);
    expect(handed.session.phasePlan?.phases[0]!.status).toBe("done");
    expect(t5.args.prompt).toContain("【项目阶段进度（继承自原会话");
    expect(t5.args.prompt).toContain("第二步：标杆页");
    expect(t5.args.prompt).toContain("第三步：自动升格");
    expect(formatPhasePlanForPrompt(handed.session.phasePlan!, "handoff")).toContain("请先对照当前工作区代码和提交记录核对");
    t5.finish({ status: "completed" });
    await until(() => mgr.store.binding(handed.session.platformSessionId)!.status === "idle");

    // 用户手动编辑阶段状态 -> 立即落盘并带 manualLock
    const edited = mgr.editPhasePlan(handed.session.platformSessionId, { action: "set-status", phaseId: "p3", status: "skipped" });
    expect(edited.phasePlan?.phases[2]!.status).toBe("skipped");
    expect(edited.phasePlan?.phases[2]!.manualLock).toBe(true);
  });
});

describe("confirmed scope and delivery facts", () => {
  const table = "| 阶段 | 能力 | 验收 |\n|---|---|---|\n| P2.1 | 实时计算 | 参数 |\n| P2.2 | 复杂表单 | 联动 |\n| P2.3 | 方案对比 | 共同参数 |";
  const user = "确认按 P2.1、P2.2、P2.3 的顺序推进";
  it("accepts approved deliverables only, including repeated priority levels", () => {
    expect(confirmedRows("那你按计划继续", "| 剩余工作 | 当前状态 |\n|---|---|\n| 渲染 | 未做 |\n| 路由 | 未做 |")?.map(r => r.title)).toEqual(["渲染","路由"]);
    const guard = "按计划继续，先不部署";
    const scoped = captureConfirmedPlan(undefined, "P2", 1, guard, table)!;
    expect(scoped.confirmation).toBe(guard);
    expect(phasePlanModule.phaseFocus(scoped)).toContain(guard);
    const proposal = "| 优先级 | 改造 |\n|---|---|\n| P0 | 确认 |\n| P0 | 部署 |\n| P1 | 主线 |\n| P2 | 纠偏 |";
    expect(confirmedRows("开始改，按建议的 P0、P1、P2 优先级推进。", proposal)).toHaveLength(4);
    for (const text of ["选方案 A", "按计划继续吗？", "确认按 P2.1 的顺序推进", "先不按计划继续", "只做第一个，其他先不做"]) {
      expect(confirmedRows(text, table)).toBeUndefined();
    }
    expect(confirmedRows("按计划继续", "```md\n" + table + "\n```")).toBeUndefined();
    expect(confirmedRows("按计划继续", "| 参数 | 金额 |\n|---|---|\n| 月 | 10 |\n| 年 | 120 |")).toBeUndefined();
  });

  it("preserves original scope and rejects speculative structural changes and unsupported completion", () => {
    const plan = captureConfirmedPlan(undefined, "P2", 3, user, table)!;
    const ctx = { turnNo: 3, userTurn: true, userText: user, assistantText: "日志检查完成", hasUndeployedCode: false, turnFailedOrInterrupted: false, now: "now" };
    const result = applyPhasePlanPatches(plan, [
      { action: "set_status", id: "p3", status: "done", evidence: "日志检查完成" },
      { action: "append", title: "验收部署" },
      { action: "split", id: "p2", children: [{title:"改写"},{title:"发布"}] }
    ], ctx);
    expect(result.changed).toBe(false);
    expect(applyPhasePlanPatches(plan, [{action:"set_status",id:"p3",status:"done",evidence:"P2.3 尚未开始"}],
      {...ctx, assistantText:"P2.3 尚未开始"}).changed).toBe(false);
    const actual = applyPhasePlanPatches(plan, [{ action: "set_status", id: "p3", status: "done", evidence: "P2.3 方案对比完成" }],
      { ...ctx, assistantText: "P2.3 方案对比完成", hasUndeployedCode: true });
    expect(actual.plan.phases[2]).toMatchObject({ status: "ready_to_deploy", confirmedScope: "| P2.3 | 方案对比 | 共同参数 |" });
    expect(phasePatchPrompt({ plan, userTurn: true, user, prevAssistant: "上轮原始定义", assistant: "完成", hasUndeployedCode: false, turnFailedOrInterrupted: false })).toContain("上轮原始定义");
  });

  it("counts waits as unfinished, skips blocked suggestions, and never accepts automatic confirmation", () => {
    const phases = samplePlan({ phases: [
      { id:"a", title:"设备验收", status:"waiting_external" }, { id:"b", title:"方案对比", status:"waiting_confirmation" }
    ] });
    expect(phasePlanStats(phases)).toMatchObject({ remaining:2, waitingExternal:1, waitingConfirmation:1, allSettled:false });
    expect(nextActivePhase(phases)).toBeUndefined();
    const qr = withPhasePlanGuard({state:"ready", replies:[{ label:"继续设备验收", text:"继续设备验收" }, {label:"部署",text:"提交并部署",action:"deploy"}]}, phases);
    expect(qr.replies.map(r => r.label)).toEqual(["核对外部条件"]);
    const update = applyPhasePlanPatches(phases, [{action:"set_status", id:"b", status:"done"}], {
      turnNo:2, userTurn:false, userText:"", hasUndeployedCode:false, turnFailedOrInterrupted:false, now:"now"
    });
    expect(update.changed).toBe(false);
    const value = {patches:[{action:"set_status",id:"a",status:"waiting_external"},{action:"set_status",id:"b",status:"waiting_confirmation"}]};
    phasePlanModule.validatePhasePatch(value);
    expect(value.patches).toHaveLength(2);
  });

  it("corrects only verified, matching source IDs once, preserving manual edits, status and unrelated phases", () => {
    const plan = samplePlan({ policyVersion:"phase-plan@1", phases:[{id:"p4",title:"P2",status:"in_progress",children:[
      {id:"a", title:"P2.1 自定",status:"done",sourceTurnNo:5,manualLock:true},
      {id:"b", title:"P2.2 实施方案",status:"in_progress",sourceTurnNo:5},
      {id:"c", title:"P2.3 验收部署",status:"pending",sourceTurnNo:5}
    ]}] });
    const events = [
      {kind:"message",turnNo:4,role:"assistant",text:table},
      {kind:"message",turnNo:5,role:"user",source:"platform",origin:webUserOrigin("test"),text:"【项目阶段进度】已暂缓\n\n【用户消息】\n"+user}
    ] as ProjectedEvent[];
    const next = restoreConfirmedTitles(plan, events);
    expect(next.phases[0].children?.map(p=>p.title)).toEqual(["P2.1 自定","P2.2 复杂表单","P2.3 方案对比"]);
    expect(next.phases[0].children?.[1].status).toBe("in_progress");
    expect(restoreConfirmedTitles(next, events)).toBe(next);
    expect(restoreConfirmedTitles(plan, [events[0],{...events[1],origin:originOf("harness.quota-resume")}])).toBe(plan);
    expect(restoreConfirmedTitles(plan, [{...events[0],text:table.replace("P2.3","P3.1")},events[1]])).toBe(plan);
  });

  it("requires the exact verified deploy request on an archived final turn", () => {
    const origin = originOf("harness.deploy-result",{causedBy:"deploy:req"});
    const plan = samplePlan({lastEvaluatedTurnNo:7, policyVersion:"phase-plan@1"});
    const b = { archived:true, deployRounds:[{requestId:"req"}], turns:[{turnNo:7, clientMessageId:"msg", status:"completed",origin}] } as SessionBinding;
    const notice = { key:"user:msg",turnNo:7,source:"platform",kind:"message",role:"user",origin,text:"[pi-agent 自动部署通知] 已上线：7927a14（包含请求）" } as ProjectedEvent;
    const next = repairHistoricalPlan(b,plan,[notice]);
    expect(next.phases.map(p => p.status)).toEqual(["done","done","pending"]);
    expect(repairHistoricalPlan(b,next,[notice])).toBe(next);
    expect(repairHistoricalPlan(b,plan,[{...notice,origin:webUserOrigin("test")}])).toBe(plan);
    expect(repairHistoricalPlan(b,plan,[{...notice,origin:{...origin,causedBy:"deploy:other"}}])).toBe(plan);
    expect(repairHistoricalPlan({...b,archived:false},plan,[notice])).toBe(plan);
  });
});
