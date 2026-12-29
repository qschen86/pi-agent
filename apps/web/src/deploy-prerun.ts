/**
 * 后台预跑的调度：会话一轮结束、有可部署的改动时，在后台按正式选测范围把测试先跑一遍（验证服务的 platform-preflight）。
 * 预跑只用重型测试名额的空档：有正式部署在排队 / 在跑门禁时它让行（任务以退出码 75 结束或被取消），
 * 已跑完的分段已经记下。这里隔一会儿再提交一次，接着没跑完的跑；会话有了新一轮、自己排上了部署、
 * 或超过时间窗 / 次数上限就不再提交。预跑不登记部署，不改会话分支。
 *
 * 结果由两处消费：通过的文件 → 正式门禁不再重跑（run-test-gate.mjs）；确认的确定性失败 → 点部署时直接交给会话修（deploy-queue.ts）。
 */
import type { VerifyService } from "./verify-routes.js";

/** 预跑让行 / 没跑完时的退出码（scripts/deploy-preflight.mjs PREFLIGHT_YIELD_EXIT） */
const YIELD_EXIT = 75;
const WAITING = ["created", "queued", "running"];

export interface PrerunTarget { key: string; sessionId: string; workspace: string; turnNo: number }
export interface DeployPrerun {
  schedule(target: PrerunTarget): void;
  /** 测试用：某个会话当前跟着的预跑（没有就是已经结束或放弃） */
  tracking(sessionId: string): { key: string; tries: number; jobId?: string } | undefined;
  stop(): void;
}

export function createDeployPrerun(opts: {
  verify: Pick<VerifyService, "start" | "status">;
  stillWanted: (target: PrerunTarget) => Promise<boolean>;
  /** 此刻有部署请求在排队：提交了也是立刻让行，先不提交（不算次数，时间窗照算） */
  busy?: () => boolean;
  /** 多久看一次：任务还在排队 / 在跑就接着等，让行了就再提交 */
  retryMs?: number;
  /** 一轮结束后最多跟多久、最多提交几次 */
  windowMs?: number;
  maxTries?: number;
  now?: () => number;
}): DeployPrerun {
  const retryMs = opts.retryMs ?? 120_000, windowMs = opts.windowMs ?? 45 * 60_000, maxTries = opts.maxTries ?? 12, now = opts.now ?? Date.now;
  interface Entry extends PrerunTarget { since: number; tries: number; jobId?: string; timer?: ReturnType<typeof setTimeout> }
  const entries = new Map<string, Entry>();
  const drop = (e: Entry): void => { if (e.timer) clearTimeout(e.timer); if (entries.get(e.sessionId) === e) entries.delete(e.sessionId); };
  const rearm = (e: Entry): void => {
    e.timer = setTimeout(() => { void step(e).catch(() => drop(e)); }, retryMs);
    e.timer.unref?.();
  };

  /** 上一次提交的任务是否让行了（要再提交）；还在等 / 已有结论返回 "wait" / "done" */
  const lastOutcome = async (e: Entry): Promise<"wait" | "done" | "yielded"> => {
    if (!e.jobId) return "yielded";
    let st: Record<string, unknown>;
    try { st = await opts.verify.status(e.jobId); } catch { return "yielded"; } // 任务记录没了：当作没跑成
    const state = String(st["state"] ?? "");
    if (WAITING.includes(state)) return "wait";
    if (state === "cancelled") return "yielded"; // 正式部署抢占
    const steps = Array.isArray(st["steps"]) ? st["steps"] as Array<{ exitCode?: number | null }> : [];
    // 通过，或有了明确结论（确认的失败、预检没过）：不再提交
    return steps.some((s) => s.exitCode === YIELD_EXIT) ? "yielded" : "done";
  };

  async function step(e: Entry): Promise<void> {
    if (entries.get(e.sessionId) !== e) return;
    if (!await opts.stillWanted(e)) return drop(e);
    const outcome = await lastOutcome(e);
    if (entries.get(e.sessionId) !== e) return;
    if (outcome === "done") return drop(e);
    if (outcome === "wait") return rearm(e);
    if (e.tries >= maxTries || now() - e.since > windowMs) return drop(e);
    if (opts.busy?.()) return rearm(e);
    e.tries++;
    const r = await opts.verify.start({
      profile: "platform-preflight", workspace: e.workspace, notify: "none", noRevision: true,
      requester: { sessionId: e.sessionId, turnNo: e.turnNo }, idempotencyKey: e.tries === 1 ? e.key : `${e.key}-${e.tries}`
    });
    if (entries.get(e.sessionId) !== e) return;
    const jobId = r["jobId"];
    if (typeof jobId !== "string") return drop(e); // 拿不到任务号就没法跟，不重复提交
    e.jobId = jobId;
    rearm(e);
  }

  return {
    schedule(target) {
      const cur = entries.get(target.sessionId);
      if (cur?.key === target.key) return;
      if (cur) drop(cur);
      const e: Entry = { ...target, since: now(), tries: 0 };
      entries.set(target.sessionId, e);
      void step(e).catch(() => drop(e));
    },
    tracking(sessionId) { const e = entries.get(sessionId); return e ? { key: e.key, tries: e.tries, ...(e.jobId ? { jobId: e.jobId } : {}) } : undefined; },
    stop() { for (const e of [...entries.values()]) drop(e); }
  };
}
