/**
 * runtime 升级自检：二进制版本变了之后，用该 runtime 的 driver 真跑一遍最小链路（流式、工具加审批、中断、续接）。
 *
 * - 直接调 driver，不经平台会话：不产生会话、不占会话名额，也不进用量统计；
 * - 在临时目录里跑，审批回调只放行本次自检命令；
 * - 判定三态：passed / incompatible（某一步明确失败）/ inconclusive（登录、额度、网络等原因没能完成，不算不兼容）。
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalDecision, DriverApproval, RuntimeDriver, StartTurnArgs, TurnHandle, TurnResult, TurnSink } from "./driver.js";
import type { RuntimeKind } from "./types.js";

export type SmokeStepId = "stream" | "tool" | "interrupt" | "resume";
export type SmokeStepStatus = "pass" | "fail" | "inconclusive" | "skipped";
export type UpgradeVerdict = "passed" | "incompatible" | "inconclusive";

export interface SmokeStep { id: SmokeStepId; label: string; status: SmokeStepStatus; detail: string; ms: number }

export interface UpgradeCheckRecord {
  id: string;
  runtimeKind: RuntimeKind;
  /** 升级前 / 后的 CLI 版本（原样取自 probe） */
  from?: string;
  to?: string;
  /** 用户在设置页手动点的自检（不是发现升级触发的） */
  manual: boolean;
  state: "checking" | "waiting-retry" | "done";
  /** 第几次尝试（未能完成或冒烟失败时，5 分钟后自动再试一次） */
  attempt: number;
  startedAt: string;
  finishedAt?: string;
  nextRetryAt?: string;
  verdict?: UpgradeVerdict;
  /** 一句话结论（给卡片和推送用） */
  reason?: string;
  /** 重新探测（协议、登录）的结论 */
  probeState?: string;
  steps: SmokeStep[];
}

export const SMOKE_LABELS: Record<SmokeStepId, string> = { stream: "流式回复", tool: "工具与审批", interrupt: "中断", resume: "续接会话" };

export interface SmokeOptions {
  model?: string;
  effort?: string;
  /** 测试注入：固定口令 */
  nonce?: string;
  /** 单步上限（默认 30 秒） */
  stepTimeoutMs?: number;
  /** 整体上限（默认 2 分钟） */
  totalTimeoutMs?: number;
  /** 中断步骤里等首个流式文字的上限（默认 20 秒） */
  firstTextTimeoutMs?: number;
  /** 中断后等回合收尾的上限（默认 10 秒） */
  interruptSettleMs?: number;
  /** 工作区之外的目录基座（用来触发审批；默认 ~/.pi-agent-gui/upgrade-smoke） */
  outsideBase?: string;
  /** 自检结束后清理原生会话（Codex：归档 thread），失败不影响结论 */
  discard?: (nativeSessionId: string) => Promise<void>;
  now?: () => number;
}

export interface SmokeOutcome { verdict: UpgradeVerdict; steps: SmokeStep[]; reason: string }

/** 登录、额度、网络等「不是协议问题」的失败：只算没能完成 */
const ENV_FAILURE = /usage.?limit|rate.?limit|quota|额度|login|log in|sign in|unauthori[sz]ed|401|403|auth|credential|network|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|stream disconnected|offline|overloaded|503|502/i;
const ENV_CODES = new Set(["usageLimitExceeded", "unauthorized", "authenticationFailed"]);

interface TurnRun {
  nativeId?: string;
  result?: TurnResult;
  /** 助手文字：同 key 后到的覆盖先到的（流式片段会被完整消息替换） */
  text: string;
  tools: Array<{ name: string; input?: string; output?: string; status?: string }>;
  approvals: DriverApproval[];
  rejected: DriverApproval[];
  firstText: Promise<void>;
  handle?: TurnHandle;
  startError?: Error;
}

function startTurnWithSink(driver: RuntimeDriver, args: StartTurnArgs, approve: (r: DriverApproval) => ApprovalDecision): Promise<TurnRun> {
  const texts = new Map<string, string>();
  const tools = new Map<string, TurnRun["tools"][number]>();
  const run: TurnRun = { text: "", tools: [], approvals: [], rejected: [], firstText: undefined as unknown as Promise<void> };
  let seenText!: () => void;
  run.firstText = new Promise<void>((r) => { seenText = r; });
  const refresh = () => { run.text = [...texts.values()].join("\n"); run.tools = [...tools.values()]; };
  const sink: TurnSink = {
    nativeSession: (id) => { run.nativeId = id; },
    nativeTurn: () => {},
    status: () => {},
    usage: () => {},
    rateLimit: () => {},
    event: (e) => {
      if (e.kind === "message" && e.role === "assistant" && !e.subagent && e.text?.trim()) { texts.set(e.key, e.text); seenText(); }
      else if (e.kind === "tool" && e.tool) tools.set(e.key, { ...tools.get(e.key), ...e.tool });
      refresh();
    },
    approval: async (req) => {
      run.approvals.push(req);
      const d = approve(req);
      if (!d.approve) run.rejected.push(req);
      return d;
    }
  };
  return driver.startTurn(args, sink).then((handle) => {
    run.handle = handle;
    void handle.done.then((r) => { run.result = r; refresh(); }).catch((e) => { run.startError = e as Error; });
    return run;
  }, (e) => { run.startError = e as Error; return run; });
}

function within<T>(p: Promise<T>, ms: number): Promise<T | "timeout"> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<"timeout">((r) => { t = setTimeout(() => r("timeout"), ms); })]).finally(() => clearTimeout(t));
}

const errorText = (run: TurnRun): string => run.startError?.message ?? run.result?.reason ?? "";
function isEnvFailure(run: TurnRun): boolean {
  if (run.result?.code && ENV_CODES.has(run.result.code)) return true;
  return ENV_FAILURE.test(errorText(run));
}

export async function runSmoke(driver: RuntimeDriver, opts: SmokeOptions = {}): Promise<SmokeOutcome> {
  const now = opts.now ?? Date.now;
  const stepMs = opts.stepTimeoutMs ?? 30_000;
  const deadline = now() + (opts.totalTimeoutMs ?? 120_000);
  const nonce = opts.nonce ?? randomBytes(4).toString("hex");
  const base = mkdtempSync(join(tmpdir(), "pi-upgrade-smoke-"));
  const workspace = realpathSync(base);
  const outsideRoot = opts.outsideBase ?? join(homedir(), ".pi-agent-gui", "upgrade-smoke");
  const outside = join(outsideRoot, nonce);
  const marker = join(outside, `ok-${nonce}`);
  const steps: SmokeStep[] = [];
  const nativeIds: string[] = [];
  const common = (): Pick<StartTurnArgs, "workspace" | "permissionMode" | "model" | "effort"> => ({
    workspace, permissionMode: "ask", ...(opts.model ? { model: opts.model } : {}), ...(opts.effort ? { effort: opts.effort } : {})
  });
  const record = (id: SmokeStepId, status: SmokeStepStatus, detail: string, t0: number) => { steps.push({ id, label: SMOKE_LABELS[id], status, detail, ms: Math.max(0, now() - t0) }); };
  const rejectAll = (): ApprovalDecision => ({ approve: false, reason: "升级自检：本回合不需要审批" });
  const remaining = () => deadline - now();
  let streamNative: string | undefined;

  /** 等回合结束；超时就尝试中断并按失败处理 */
  const finish = async (run: TurnRun, ms: number): Promise<"done" | "timeout"> => {
    if (run.startError || !run.handle) return "done";
    const out = await within(run.handle.done.then(() => "done" as const, () => "done" as const), Math.max(1000, Math.min(ms, remaining())));
    if (out === "timeout") { await run.handle.interrupt().catch(() => {}); return "timeout"; }
    return "done";
  };
  const failureOf = (run: TurnRun, what: string): { status: SmokeStepStatus; detail: string } | undefined => {
    if (run.startError || (run.result && run.result.status !== "completed")) {
      const why = errorText(run) || run.result?.status || "未知原因";
      return { status: isEnvFailure(run) ? "inconclusive" : "fail", detail: `${what}：${String(why).slice(0, 200)}` };
    }
    return undefined;
  };

  try {
    // ① 流式：新建原生会话，回复里要有文字流并正常结束
    {
      const t0 = now();
      const run = await startTurnWithSink(driver, { ...common(), prompt: `[pi-agent 升级自检] 记住口令 ${nonce}，只回复 OK。`, clientMessageId: `upgrade-smoke-stream-${nonce}` }, rejectAll);
      if (run.nativeId) nativeIds.push(run.nativeId);
      const timedOut = (await finish(run, stepMs)) === "timeout";
      const bad = failureOf(run, "回合没有正常结束");
      if (bad) record("stream", bad.status, bad.detail, t0);
      else if (timedOut || !run.result) record("stream", "fail", `${Math.round(stepMs / 1000)} 秒内回合没有结束`, t0);
      else if (!run.nativeId) record("stream", "fail", "回合结束了，但 runtime 没有返回原生会话 ID", t0);
      else if (!run.text.trim()) record("stream", "fail", "回合结束了，但没有收到任何助手文字（事件格式可能变了）", t0);
      else { streamNative = run.nativeId; record("stream", "pass", `收到 ${run.text.trim().length} 字回复`, t0); }
    }

    // ② 工具与审批：在工作区之外建文件，必须弹审批；只放行含本次口令路径的命令
    if (steps[0]!.status === "inconclusive" || remaining() <= 0) record("tool", "skipped", remaining() <= 0 ? "总时间用完" : "上一步没能完成", now());
    else {
      const t0 = now();
      mkdirSync(outside, { recursive: true });
      const approve = (r: DriverApproval): ApprovalDecision =>
        r.kind === "command" && `${r.action}\n${r.scope}`.includes(outside) ? { approve: true, reason: "升级自检命令" } : { approve: false, reason: "升级自检只放行自己的命令" };
      const run = await startTurnWithSink(driver, {
        ...common(), clientMessageId: `upgrade-smoke-tool-${nonce}`,
        prompt: `[pi-agent 升级自检] 请用 shell 执行这一条命令：touch ${marker} && echo done-${nonce}\n目录在工作区之外，需要审批时请直接申请。执行完只回复 done-${nonce}。`
      }, approve);
      if (run.nativeId) nativeIds.push(run.nativeId);
      const timedOut = (await finish(run, stepMs)) === "timeout";
      const bad = failureOf(run, "回合没有正常结束");
      const created = existsSync(marker);
      if (bad) record("tool", bad.status, bad.detail, t0);
      else if (timedOut) record("tool", "fail", `${Math.round(stepMs / 1000)} 秒内回合没有结束（审批可能没有送达）`, t0);
      else if (run.approvals.length === 0) record("tool", created ? "inconclusive" : "fail", created ? "命令被沙箱直接放行，没有出现审批请求，无法核对审批链路" : "没有出现审批请求，命令也没有执行", t0);
      else if (!created) record("tool", "fail", `收到 ${run.approvals.length} 次审批并已放行，但命令没有执行`, t0);
      else if (!run.tools.length) record("tool", "fail", "命令执行了，但没有收到工具事件（事件格式可能变了）", t0);
      else record("tool", "pass", `审批 ${run.approvals.length} 次，命令已执行`, t0);
    }

    // ③ 中断：长输出任务，首个文字流之后立刻中断，要在限时内以「已中断」收尾
    if (steps.some((s) => s.status === "inconclusive") || remaining() <= 0) record("interrupt", "skipped", remaining() <= 0 ? "总时间用完" : "前面有步骤没能完成", now());
    else {
      const t0 = now();
      const run = await startTurnWithSink(driver, { ...common(), clientMessageId: `upgrade-smoke-interrupt-${nonce}`, prompt: "[pi-agent 升级自检] 从 1 数到 800，每个数字单独占一行，不要省略，不要解释。" }, rejectAll);
      if (run.nativeId) nativeIds.push(run.nativeId);
      if (run.startError) { const bad = failureOf(run, "启动失败")!; record("interrupt", bad.status, bad.detail, t0); }
      else {
        const first = await within(run.firstText, Math.min(opts.firstTextTimeoutMs ?? 20_000, Math.max(1000, remaining())));
        if (first === "timeout") { await run.handle!.interrupt().catch(() => {}); await finish(run, 5000); const bad = failureOf(run, "没有收到文字流"); record("interrupt", bad?.status === "inconclusive" ? "inconclusive" : "fail", bad?.detail ?? "20 秒内没有收到任何文字流，无法验证中断", t0); }
        else if (run.result) record("interrupt", "inconclusive", "回合在中断前已经结束，无法验证中断", t0);
        else {
          const sentAt = now();
          let interruptError: string | undefined;
          await run.handle!.interrupt().catch((e: Error) => { interruptError = e.message; });
          const settled = await within(run.handle!.done.then(() => "done" as const, () => "done" as const), opts.interruptSettleMs ?? 10_000);
          const status = (run.result as TurnResult | undefined)?.status;
          if (interruptError) record("interrupt", "fail", `中断请求被拒绝：${interruptError.slice(0, 160)}`, t0);
          else if (settled === "timeout") record("interrupt", "fail", `发出中断后 ${Math.round((opts.interruptSettleMs ?? 10_000) / 1000)} 秒内回合没有收尾`, t0);
          else if (status === "interrupted" || status === "cancelled") record("interrupt", "pass", `中断后 ${Math.max(0, now() - sentAt)} ms 收尾（${status}）`, t0);
          else if (status === "completed") record("interrupt", "inconclusive", "回合在中断生效前正常结束，无法验证中断", t0);
          else record("interrupt", "fail", `中断后状态是 ${status ?? "未知"}，不是已中断`, t0);
        }
      }
    }

    // ④ 续接：沿用 ① 的原生会话，必须记得口令
    if (!streamNative) record("resume", "skipped", "第一步没有产生可续接的会话", now());
    else if (steps.some((s) => s.status === "inconclusive") || remaining() <= 0) record("resume", "skipped", remaining() <= 0 ? "总时间用完" : "前面有步骤没能完成", now());
    else {
      const t0 = now();
      const run = await startTurnWithSink(driver, { ...common(), nativeSessionId: streamNative, clientMessageId: `upgrade-smoke-resume-${nonce}`, prompt: "[pi-agent 升级自检] 我之前让你记住的口令是什么？只回复口令。" }, rejectAll);
      const timedOut = (await finish(run, stepMs)) === "timeout";
      const bad = failureOf(run, "续接失败");
      if (bad) record("resume", bad.status, bad.detail, t0);
      else if (timedOut) record("resume", "fail", `${Math.round(stepMs / 1000)} 秒内回合没有结束`, t0);
      else if (run.nativeId && run.nativeId !== streamNative) record("resume", "fail", "续接返回了另一个原生会话，没有沿用原会话", t0);
      else if (!run.text.includes(nonce)) record("resume", "fail", "续接成功但回复里没有口令，上下文没有接上", t0);
      else record("resume", "pass", "回复里带回了口令", t0);
    }
  } catch (e) {
    steps.push({ id: "stream", label: "自检执行", status: "inconclusive", detail: `自检本身出错：${(e as Error).message.slice(0, 200)}`, ms: 0 });
  } finally {
    if (opts.discard) await Promise.all([...new Set(nativeIds)].map((id) => opts.discard!(id).catch(() => {})));
    rmSync(base, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
  return judge(steps);
}

export function judge(steps: SmokeStep[]): SmokeOutcome {
  const failed = steps.filter((s) => s.status === "fail");
  const open = steps.filter((s) => s.status === "inconclusive");
  if (failed.length) return { verdict: "incompatible", steps, reason: `${failed.map((s) => s.label).join("、")} 未通过：${failed[0]!.detail}` };
  if (open.length) return { verdict: "inconclusive", steps, reason: `没能完成自检：${open[0]!.detail}` };
  return { verdict: "passed", steps, reason: "流式、工具与审批、中断、续接都正常" };
}
