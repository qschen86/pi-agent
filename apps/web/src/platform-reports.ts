/**
 * 平台外部脚本的事实上报（会话流 V3.2 §4.4）：POST /api/platform/reports。
 *
 * 部署守候进程、验证 worker 不再把消息正文发给会话，只报一个记录 id；这里读平台自己的记录、核对归属与状态，
 * 再用原来的模板生成消息，以登记的平台来源发出。请求体里的正文类字段一律不用。
 * 威胁模型只承诺正确性（§2）：伪造上报最多让一条真实存在的结果重复通知一次（被幂等挡住），编不出内容。
 */
import { originOf, RuntimeError, type MessageOrigin, type RuntimeSessionManager } from "@pi-agent/runtime-sessions";
import { autoResolvePrompt, notifyKey as deployNotifyKey, notifyPrompt, readDeployOutcome, shouldWakeSessionForDeploy } from "../../../scripts/deploy-when-idle.mjs";
import { assertJobId, readJob, verifyDirs, type VerifyDirs } from "../../../scripts/verify/job-store.mjs";
import { notificationPrompt, notifyKey as verifyNotifyKey, shouldNotify } from "../../../scripts/verify/notify.mjs";

export interface PlatformReportSources {
  /** 验证任务存储（默认同验证服务：$PI_AGENT_GUI_ROOT 或 ~/.pi-agent-gui） */
  verifyDirs?: VerifyDirs;
  /** 部署守候进程的数据根（默认同上） */
  whenIdleRoot?: string;
}

const ID = /^[A-Za-z0-9_-]{1,120}$/;
const KEY = /^[A-Za-z0-9_-]{8,80}$/;
const fail = (message: string, status: 400 | 404 | 409, code: string): never => { throw new RuntimeError(message, status, code); };

interface Planned { session: string; key: string; prompt: string; origin: MessageOrigin; actor: string; deployOutcome?: "success" | "failed" }

/** 守候进程的部署结局 → 阶段计划口径；门禁自动重试还没出结局，不算 */
function deployPhaseOutcome(outcome: unknown): "success" | "failed" | undefined {
  if (outcome === "ok" || outcome === "already-live") return "success";
  if (outcome === "failed" || outcome === "rejected" || outcome === "expired") return "failed";
  return undefined;
}

function plan(body: Record<string, unknown>, sources: PlatformReportSources): Planned {
  const type = String(body["type"] ?? "");
  if (type === "verify-finished") {
    const jobId = String(body["jobId"] ?? "");
    try { assertJobId(jobId); } catch { fail("缺少有效的 jobId", 400, "RT_INPUT"); }
    const r = readJob(sources.verifyDirs ?? verifyDirs(), jobId) as { ok: boolean; job?: Record<string, any> };
    if (!r.ok || !r.job) return fail("验证任务不存在", 404, "RT_NOT_FOUND");
    // 已经通知过不影响核对（重放由幂等键处理）；其余条件与 worker 的 shouldNotify 一致
    if (!shouldNotify({ ...r.job, notification: null })) fail("这条验证结果不需要通知会话", 409, "RT_STATE");
    return {
      session: String(r.job["notifySession"]), key: verifyNotifyKey(jobId), prompt: notificationPrompt(r.job),
      origin: originOf("harness.verify-notify", { channel: "internal", causedBy: `verify:${jobId}` }), actor: "system:verify-notify"
    };
  }
  if (type === "deploy-outcome" || type === "deploy-integration") {
    const requestId = String(body["requestId"] ?? "");
    if (!ID.test(requestId)) fail("缺少有效的 requestId", 400, "RT_INPUT");
    const rec = readDeployOutcome(type, requestId, sources.whenIdleRoot) as { session: string; key?: string; fields: Record<string, any> } | undefined;
    if (!rec) return fail("部署记录不存在", 404, "RT_NOT_FOUND");
    const f = rec.fields;
    if (type === "deploy-outcome") {
      if (f["requestId"] !== requestId) fail("部署记录与请求不一致", 409, "RT_STATE");
      const gate = f["outcome"] === "gate-retry";
      if (!gate && !shouldWakeSessionForDeploy(f["outcome"], f["detail"])) fail("这条部署结果不需要唤醒会话", 409, "RT_STATE");
      return {
        session: rec.session, key: deployNotifyKey(requestId), prompt: notifyPrompt(f as never),
        origin: originOf(gate ? "harness.deploy-gate-retry" : "harness.deploy-result", { channel: "internal", causedBy: `deploy:${requestId}` }),
        actor: gate ? "system:deploy-gate-retry" : "system:deploy-result",
        ...(deployPhaseOutcome(f["outcome"]) ? { deployOutcome: deployPhaseOutcome(f["outcome"])! } : {})
      };
    }
    if (f["stage"] !== "integration" || !Array.isArray(f["conflicts"]) || !Number.isInteger(f["attempt"]) || !KEY.test(String(rec.key ?? ""))) fail("部署集成冲突记录不完整", 409, "RT_STATE");
    return {
      session: rec.session, key: String(rec.key), prompt: autoResolvePrompt(f as never),
      origin: originOf("harness.deploy-auto-resolve", { channel: "internal", causedBy: `deploy:${requestId}#${f["attempt"]}` }), actor: "deploy-auto-resolve"
    };
  }
  return fail(`未知的上报类型：${type || "（空）"}`, 400, "RT_INPUT");
}

export async function deliverPlatformReport(mgr: RuntimeSessionManager, body: Record<string, unknown>, sources: PlatformReportSources = {}) {
  const p = plan(body, sources);
  const claimed = body["session"];
  if (claimed !== undefined && claimed !== p.session) fail("上报的会话与记录不一致", 409, "RT_STATE");
  const b = mgr.store.binding(p.session) ?? fail("会话不存在", 404, "RT_NOT_FOUND");
  const result = await mgr.sendTurn(p.session, { idempotencyKey: p.key, prompt: p.prompt, expectedRevision: b.bindingRevision, origin: p.origin }, p.actor);
  // 带红放行同样已上线。plan 已校验本机结果记录和会话归属。
  if (p.deployOutcome === "success") mgr.confirmAutoDeployment(p.session, String(body["requestId"]));
  // 唤醒会话的部署结果（失败、带红上线）同样按事实推进阶段计划，和纯通知同一口径
  if (p.deployOutcome && !result.replayed) {
    mgr.applyDeploymentOutcomeToPhasePlan(p.session, p.deployOutcome, { ...(result.session.turns.at(-1)?.turnNo !== undefined ? { turnNo: result.session.turns.at(-1)!.turnNo } : {}) });
  }
  return result;
}
