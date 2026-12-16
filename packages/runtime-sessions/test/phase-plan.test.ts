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
  phasePlanStats,
  shouldAttemptPhasePlanCreate
} from "../src/phase-plan.js";
import type { SessionPhasePlan } from "../src/phase-plan.js";
import { withDeploymentPriority, withPhasePlanGuard } from "../src/quick-replies.js";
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

describe("phase-plan core rules", () => {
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

    // 热续聊第 2 轮：不往主模型上下文塞 phasePlan（0 缓存损耗）
    const roleBefore = t1.args.roleInstructions;
    phasePlanMock.mockResolvedValueOnce(jsonRes({ patches: [] }));
    await mgr.sendTurn(id, { idempotencyKey: `t2-${randomUUID()}`, expectedRevision: bAfterDeploy.bindingRevision, prompt: "先查一下日志" }, "test");
    await until(() => driver.turns.length === 2);
    const t2 = driver.turns[1]!;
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
