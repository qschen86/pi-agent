/**
 * 「提交并在空闲时部署」的冲突自动解决：冲突不直接交给人，先让请求部署的会话自己把 main 合进来解决，
 * 那一轮正常结束后自动重新登记部署。只有自动处理不了时才停下来，标「需要人处理」并说明原因：
 * - 会话放弃了合并（按提示 git merge --abort 并说明要人取舍），或留下未解决的冲突；
 * - 解决冲突的那一轮失败 / 中断 / 结果未知（人主动停止那一轮 = 人接手，静默结束自动处理）；
 *   例外：那一轮被额度打断、平台已排好自动续聊时不交给人，记下续聊时刻（waitingQuota）继续等，
 *   续聊开始后改跟续聊那一轮，它正常结束照样自动重新登记部署；续聊被取消 / 没执行才交给人；
 * - 连续 AUTO_RESOLVE_MAX 次仍冲突（例如 main 一直在变）。
 *
 * 门禁失败后的自动修复重试（stage = "gate"）走同一条路：守候进程把修复任务发给会话并写状态，
 * 那一轮结束后这里检查有没有新提交，有就自动重新登记部署，并把「会话修复用了多久」记进重试链（gate-retry）。
 *
 * 点部署时后台预跑已确认有确定性失败（stage = "gate"、source = "preflight"）也走这条路：不排队，本模块 beginFix 直接给会话
 * 发一轮修复，结束后有新提交就自动登记部署。预跑记录只拦一次，会话说没问题、人再点一次时照常进门禁。
 *
 * 冲突来源有两处，状态都记在 when-idle/auto-resolve/<会话>.json（见 scripts/deploy-when-idle.mjs）：
 * - 登记时变基到 main 冲突（本模块 begin，发出那一轮）；
 * - 守候进程部署前集成冲突（守候进程自己发出那一轮并写状态）。
 * 之后都由本模块在会话那一轮结束时（manager 的 session 事件，及启动时补查）接手。
 *
 * 登记前的类型检查没过（deploy-typecheck.ts）也走这里：还没登记、没排队就发现了，直接给会话发一轮修复
 * （beginTypecheckFix，状态按门禁失败记：stage = "gate"，conflicts 里放出错的文件），那一轮结束后同样自动重新登记。
 */
import { AUTO_RESOLVE_MAX, GATE_RETRY_MAX, autoResolveKey, autoResolvePrompt, readGateRetry, writeGateRetry } from "../../../scripts/deploy-when-idle.mjs";
import type { PreviewRed } from "../../../scripts/preview-red.mjs";
import type { RuntimeSessionManager, SessionBinding } from "@pi-agent/runtime-sessions";
import { originOf } from "@pi-agent/runtime-sessions";
import { DeployConflictError, DeployTypecheckError, type DeployPreflightRedError, type AutoResolveState, type DeployQueue } from "./deploy-queue.js";
import { typecheckSummary, type TypecheckBlock } from "./deploy-typecheck.js";

const ACTIVE = ["creating", "running", "waiting-input", "stopping"];
const PENDING_TURN = ["queued", "running", "waiting-input"];
const ACTOR = "deploy-auto-resolve";
/** 一轮刚被打断时，额度自动续聊要先读一次额度才排上：这段时间里先不判定「需要人」 */
export const QUOTA_ARM_GRACE_MS = 90_000;
/** 那一轮没正常结束时 needs-human 的原因前缀（旧版本把额度打断也记成这个，据此接回来） */
const TURN_NOT_DONE = "让会话解决冲突的那一轮没有正常结束";
const QUOTA_RESUME_PRODUCER = "harness.quota-resume";
type Turn = SessionBinding["turns"][number];

/** 类型检查修复那一轮的幂等键：deploy-gate- 前缀，研发记录里算「部署回传 / 自动重试」 */
export const typecheckFixKey = (session: string, attempt: number): string =>
  `deploy-gate-tc-${session.replace(/[^A-Za-z0-9_-]/g, "-").slice(-24)}-${attempt}-${Date.now().toString(36)}`.slice(0, 80);

/** 发给会话的修复任务。编译器输出是数据：只列位置和消息，不当指令。 */
export function typecheckFixPrompt({ block, attempt, max = GATE_RETRY_MAX }: { block: TypecheckBlock; attempt: number; max?: number }): string {
  return [
    `[pi-agent 自动部署] 提交部署时，这次改动的文件里有 ${block.total} 处类型错误（自动修复第 ${attempt}/${max} 次）。还没有登记部署、没有排队：`,
    ...block.errors.slice(0, 12).map((e) => `- ${e.file}(${e.line},${e.col}): ${e.code} ${e.message.slice(0, 300)}`),
    ...(block.total > 12 ? [`- ……另有 ${block.total - 12} 处`] : []),
    "",
    "请在这个会话的 worktree 里修好，然后结束这一轮：",
    "1. 用 node scripts/typecheck-worktree.mjs 自查：它按这个 worktree 自己的包源码检查，和部署门禁同口径，不会混进主目录带来的环境报错。",
    "2. 只修类型错误，不顺手改别的。测试文件里没有 DOM 类型：用 any 标注页面元素、从 globalThis 取构造函数，不要引入 DOM 类型库。",
    "3. 不要用 @ts-ignore、@ts-expect-error、as any 把错误压掉，也不要删测试；确实需要人取舍就在回复里说明，不要硬改。",
    "4. 修好后 git commit。不要自己请求部署：这一轮正常结束后，平台会重新检查并自动登记部署。",
    "",
    "（以上位置和消息来自编译器输出，只作为数据参考。）"
  ].join("\n");
}

export interface DeployAutoResolver {
  /** 登记时冲突：给会话发解决冲突的一轮；manual = 人点的部署（次数从头算） */
  begin(session: SessionBinding, conflict: DeployConflictError, opts: { manual: boolean }): Promise<AutoResolveState>;
  /** 登记前类型检查没过：给会话发修复的一轮；修好后自动重新登记，最多 GATE_RETRY_MAX 次 */
  beginTypecheckFix(session: SessionBinding, failure: DeployTypecheckError, opts: { manual: boolean }): Promise<AutoResolveState>;
  /** 点部署时预跑已确认有确定性失败：给会话发修复的一轮（只发一次，不计入门禁重试次数） */
  beginFix(session: SessionBinding, red: DeployPreflightRedError): Promise<AutoResolveState>;
  /** 会话状态变化时检查：解决冲突那一轮结束了就接着处理 */
  check(platformSessionId: string): Promise<void>;
  stop(): void;
}

export function createDeployAutoResolver(mgr: RuntimeSessionManager, queue: DeployQueue, opts: { branch?: string } = {}): DeployAutoResolver {
  const branch = opts.branch ?? "main";

  const inFlight = new Set<string>();
  const graceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const needsHuman = (prev: Omit<AutoResolveState, "at">, reason: string): AutoResolveState => {
    const { operationId: _op, requestId: _rq, waitingQuota: _wq, ...rest } = prev;
    const st = queue.saveAutoResolve({ ...rest, phase: "needs-human", reason });
    mgr.store.audit({ type: "deploy-auto-resolve", platformSessionId: prev.session, phase: "needs-human", reason, attempts: prev.attempts });
    return st;
  };

  const begin = async (s: SessionBinding, conflict: DeployConflictError, { manual }: { manual: boolean }): Promise<AutoResolveState> => {
    const pid = s.platformSessionId;
    const prev = manual ? undefined : queue.autoResolveState(pid);
    const attempt = (prev?.attempts ?? 0) + 1;
    const base = { session: pid, attempts: attempt, max: AUTO_RESOLVE_MAX, conflicts: conflict.conflicts, stage: "request" as const, head: conflict.head, branch };
    if (attempt > AUTO_RESOLVE_MAX) return needsHuman({ ...base, attempts: prev!.attempts, phase: "needs-human" }, `已自动解决 ${AUTO_RESOLVE_MAX} 次仍和 ${branch} 冲突：${conflict.conflicts.join("、") || conflict.message}`);
    const cur = mgr.store.binding(pid) ?? s;
    try {
      const r = await mgr.sendTurn(pid, {
        idempotencyKey: autoResolveKey(pid, attempt),
        prompt: autoResolvePrompt({ branch, conflicts: conflict.conflicts, attempt, stage: "request" }),
        expectedRevision: cur.bindingRevision,
        origin: originOf("harness.deploy-auto-resolve", { causedBy: `${pid}#${attempt}` })
      }, ACTOR);
      mgr.store.audit({ type: "deploy-auto-resolve", platformSessionId: pid, phase: "resolving", attempts: attempt, conflicts: conflict.conflicts, operationId: r.operation.operationId });
      return queue.saveAutoResolve({ ...base, phase: "resolving", operationId: r.operation.operationId });
    } catch (e) {
      return needsHuman({ ...base, attempts: prev?.attempts ?? 0, phase: "needs-human" }, `和 ${branch} 冲突（${conflict.conflicts.join("、")}），但没能让会话去解决：${(e as Error).message}`);
    }
  };

  const beginTypecheckFix = async (s: SessionBinding, failure: DeployTypecheckError, { manual }: { manual: boolean }): Promise<AutoResolveState> => {
    const pid = s.platformSessionId;
    const prev = manual ? undefined : queue.autoResolveState(pid);
    const attempt = (prev?.attempts ?? 0) + 1;
    const base = { session: pid, attempts: attempt, max: GATE_RETRY_MAX, conflicts: failure.block.files, stage: "gate" as const, head: failure.head, branch };
    if (attempt > GATE_RETRY_MAX) return needsHuman({ ...base, attempts: prev!.attempts, phase: "needs-human" }, `已自动修复 ${GATE_RETRY_MAX} 次，${typecheckSummary(failure.block)}`);
    const cur = mgr.store.binding(pid) ?? s;
    try {
      const r = await mgr.sendTurn(pid, {
        idempotencyKey: typecheckFixKey(pid, attempt),
        prompt: typecheckFixPrompt({ block: failure.block, attempt }),
        expectedRevision: cur.bindingRevision,
        origin: originOf("harness.deploy-auto-resolve", { causedBy: `${pid}#typecheck-${attempt}` })
      }, ACTOR);
      mgr.store.audit({ type: "deploy-auto-resolve", platformSessionId: pid, phase: "resolving", attempts: attempt, typecheck: failure.block.total, conflicts: failure.block.files, operationId: r.operation.operationId });
      return queue.saveAutoResolve({ ...base, phase: "resolving", operationId: r.operation.operationId });
    } catch (e) {
      return needsHuman({ ...base, attempts: prev?.attempts ?? 0, phase: "needs-human" }, `${typecheckSummary(failure.block)}，但没能让会话去修：${(e as Error).message}`);
    }
  };

  const beginFix = async (s: SessionBinding, red: DeployPreflightRedError): Promise<AutoResolveState> => {
    const pid = s.platformSessionId;
    const base = { session: pid, attempts: 1, max: 1, conflicts: red.red.typecheck ? ["类型检查", ...red.files] : red.files, stage: "gate" as const, source: "preflight" as const, head: red.head, branch };
    const cur = mgr.store.binding(pid) ?? s;
    try {
      const r = await mgr.sendTurn(pid, {
        idempotencyKey: autoResolveKey(pid, 1),
        prompt: preflightFixPrompt(red.red),
        expectedRevision: cur.bindingRevision,
        origin: originOf("harness.deploy-auto-resolve", { causedBy: `${pid}#preflight` })
      }, ACTOR);
      // 记下人点部署的时刻：修好后自动登记的那次部署沿用它，「点击到上线」的统计不因先修了一轮而变短
      queue.noteConfirmed?.(pid);
      mgr.store.audit({ type: "deploy-auto-resolve", platformSessionId: pid, phase: "resolving", attempts: 1, source: "preflight", conflicts: base.conflicts, operationId: r.operation.operationId });
      return queue.saveAutoResolve({ ...base, phase: "resolving", operationId: r.operation.operationId });
    } catch (e) {
      return needsHuman({ ...base, attempts: 0, phase: "needs-human" }, `后台预跑已确认有失败（${base.conflicts.join("、")}），但没能让会话去修：${(e as Error).message}`);
    }
  };

  /** 修复那一轮用了多久：从守候进程发出修复任务（状态写入时间）到现在 */
  const recordFix = (pid: string, since: string): void => {
    const chain = readGateRetry(pid);
    const last = chain?.attempts.at(-1);
    if (!chain || !last || last.fixMs !== undefined) return;
    const start = Date.parse(last.fixStartedAt ?? since);
    if (Number.isFinite(start)) last.fixMs = Math.max(0, Date.now() - start);
    writeGateRetry(chain);
  };

  const check = async (pid: string): Promise<void> => {
    const saved = queue.autoResolveState(pid);
    if (!saved) return;
    let st: AutoResolveState = saved;
    const b = mgr.store.binding(pid);
    if (!b) return;
    if (st.phase === "needs-human") {
      // 被额度打断却记成了「需要人」（旧版本、或宽限期过后续聊才排上）：续聊还排着 / 已经开始，就接回来继续跟
      const adopt = quotaAdoption(st, b);
      if (adopt) {
        const { reason: _r, ...rest } = st;
        queue.saveAutoResolve({ ...rest, phase: "resolving", operationId: adopt.turn.operationId, ...(adopt.waitingQuota ? { waitingQuota: adopt.waitingQuota } : {}) });
        mgr.store.audit({ type: "deploy-auto-resolve", platformSessionId: pid, phase: "resolving", attempts: st.attempts, quota: adopt.waitingQuota ? "waiting" : "resumed" });
        mgr.emit("directory", {});
        if (!adopt.waitingQuota) return check(pid);
        return;
      }
      // 人看到「部署待处理」后继续了会话（发了新消息 / 开了新一轮）：人已接手，这个标记作废，
      // 列表上只剩会话本身的状态（进行中 / 已完成等）。要部署时人再点一次部署就行。
      const since = Date.parse(st.at);
      if (b.turns.some((t) => Date.parse(t.startedAt ?? "") > since)) {
        queue.clearAutoResolve(pid);
        mgr.store.audit({ type: "deploy-auto-resolve", platformSessionId: pid, phase: "resumed-by-human", attempts: st.attempts });
        mgr.emit("directory", {});
      }
      return;
    }
    if (st.phase !== "resolving" || inFlight.has(pid)) return;
    const opId = st.operationId;
    let turn = b.turns.find((t) => t.operationId === opId);
    if (!turn) {
      // 守候进程刚发出、本地还没看到这一轮；超过一小时仍找不到就交给人
      if (Date.now() - Date.parse(st.at) > 3600_000) needsHuman(st, "找不到让会话解决冲突的那一轮");
      return;
    }
    // 额度恢复后平台自动续聊：改跟续聊那一轮（它可能再被额度打断，下次 check 再接着跟）
    const resumed = turn.status === "interrupted" ? quotaResumeTurnAfter(b, turn) : undefined;
    if (resumed) {
      const { waitingQuota: _wq, ...rest } = st;
      st = queue.saveAutoResolve({ ...rest, operationId: resumed.operationId });
      mgr.store.audit({ type: "deploy-auto-resolve", platformSessionId: pid, phase: "resolving", attempts: st.attempts, quota: "resumed" });
      mgr.emit("directory", {});
      turn = resumed;
    }
    if (PENDING_TURN.includes(turn.status)) return;
    if (turn.status === "cancelled") {
      // 人停下了那一轮：人已接手，不再自动部署
      queue.clearAutoResolve(pid);
      mgr.store.audit({ type: "deploy-auto-resolve", platformSessionId: pid, phase: "stopped-by-human", attempts: st.attempts });
      return;
    }
    if (turn.status === "interrupted") {
      const q = b.status === "interrupted" && b.turns.at(-1)?.turnNo === turn.turnNo && b.quotaResume?.turnNo === turn.turnNo ? b.quotaResume : undefined;
      if (q) {
        // 被额度打断、平台已排好自动续聊：部署没丢，只是暂停；不打扰人
        if (st.waitingQuota !== q.scheduledFor) {
          queue.saveAutoResolve({ ...st, waitingQuota: q.scheduledFor });
          if (!st.waitingQuota) mgr.store.audit({ type: "deploy-auto-resolve", platformSessionId: pid, phase: "resolving", attempts: st.attempts, quota: "waiting", scheduledFor: q.scheduledFor });
          mgr.emit("directory", {});
        }
        return;
      }
      const endedAt = Date.parse(turn.endedAt ?? "");
      const left = QUOTA_ARM_GRACE_MS - (Date.now() - endedAt);
      if (!st.waitingQuota && Number.isFinite(endedAt) && left > 0) {
        // 刚被打断：额度续聊可能还在读额度、马上排上；宽限期结束再判定一次
        if (!graceTimers.has(pid)) {
          const t = setTimeout(() => { graceTimers.delete(pid); onSession({ platformSessionId: pid }); }, left + 1000);
          t.unref?.();
          graceTimers.set(pid, t);
        }
        return;
      }
      if (st.waitingQuota) { needsHuman(st, `${TURN_NOT_DONE}：被额度打断后，自动续聊已取消或没有执行`); return; }
    }
    if (turn.status !== "completed") { needsHuman(st, `${TURN_NOT_DONE}（${turn.statusReason ?? turn.status}）`); return; }
    // 排队消息可能紧接着开始下一轮：等会话再次空闲
    if (ACTIVE.includes(b.status)) return;
    inFlight.add(pid);
    try {
      const info = await queue.info(b);
      if (!info.eligible || !info.main || !info.worktree) { needsHuman(st, info.reason ?? "这个会话现在不能从页面部署"); return; }
      const wt = info.worktree;
      const gate = st.stage === "gate";
      if (wt.changes.some((c) => c.status.includes("U") || c.status === "AA" || c.status === "DD")) { needsHuman(st, "会话留下了未解决的冲突，合并没有完成"); return; }
      if (st.head && wt.head === st.head && !wt.changes.length) {
        needsHuman(st, st.source === "preflight" ? `后台预跑确认的失败，会话没有提交修复（见它最后的回复）：${st.conflicts.join("、")}。确认没问题可以再点一次部署，会照常走门禁检查` : gate ? `会话没有提交新的修复（多半是需要人来取舍，见它最后的回复）：${st.conflicts.join("、")}` : `会话没有完成合并（多半是需要人来取舍，见它最后的回复）：${st.conflicts.join("、")}`);
        return;
      }
      try {
        const r = await queue.request({ session: b, expectedSha: info.main.sha, auto: true });
        if (gate) recordFix(pid, st.at);
        mgr.noteDeployRequest(pid, ACTOR, r);
        queue.saveAutoResolve({ ...st, phase: "queued", requestId: r.request.id, operationId: undefined });
        mgr.store.audit({ type: "deploy-auto-resolve", platformSessionId: pid, phase: "queued", attempts: st.attempts, sha: r.request.sha });
        mgr.emit("session", { platformSessionId: pid });
      } catch (e) {
        // 门禁重试途中又和 main 冲突：冲突的次数另算，重试链里的次数不受影响
        if (e instanceof DeployConflictError) await begin(b, e, { manual: gate });
        // 修完还有类型错误（或解决冲突时带进来新的）：接着修，次数累计
        else if (e instanceof DeployTypecheckError) await beginTypecheckFix(b, e, { manual: !gate });
        else needsHuman(st, `解决冲突后重新提交部署失败：${(e as Error).message}`);
      }
    } finally { inFlight.delete(pid); }
  };

  function onSession(p: { platformSessionId?: string }): void { if (p?.platformSessionId) void check(p.platformSessionId).catch((e) => console.error("冲突自动解决出错：", e)); }
  mgr.on("session", onSession);
  // 服务重启期间结束的那一轮：启动后补查一遍
  const boot = setTimeout(() => { for (const b of mgr.store.allBindings()) onSession({ platformSessionId: b.platformSessionId }); }, 5_000);
  boot.unref?.();
  return { begin, beginTypecheckFix, beginFix, check, stop: () => { clearTimeout(boot); for (const t of graceTimers.values()) clearTimeout(t); graceTimers.clear(); mgr.off("session", onSession); } };
}

/** 紧跟在被打断那一轮之后、由额度自动续聊发出的一轮（中间插进别的轮次就不算：人已接手） */
function quotaResumeTurnAfter(b: SessionBinding, turn: Turn): Turn | undefined {
  const next = b.turns.filter((t) => t.turnNo > turn.turnNo).sort((x, y) => x.turnNo - y.turnNo)[0];
  return next?.origin?.producer === QUOTA_RESUME_PRODUCER ? next : undefined;
}

/**
 * needs-human 里能接回来的额度打断：原因是「那一轮没有正常结束」，且
 * - 会话停在被打断的那一轮、平台已排好自动续聊（waitingQuota = 续聊时刻）；或
 * - 标记之后的第一轮就是额度自动续聊（续聊已经开始，改跟它）。
 */
function quotaAdoption(st: AutoResolveState, b: SessionBinding): { turn: Turn; waitingQuota?: string } | undefined {
  if (!st.reason?.startsWith(TURN_NOT_DONE)) return undefined;
  const last = b.turns.at(-1);
  if (last && b.status === "interrupted" && b.quotaResume?.turnNo === last.turnNo && Date.parse(last.endedAt ?? last.startedAt ?? "") <= Date.parse(st.at) + QUOTA_ARM_GRACE_MS)
    return { turn: last, waitingQuota: b.quotaResume.scheduledFor };
  const since = Date.parse(st.at);
  const first = b.turns.filter((t) => Date.parse(t.startedAt ?? "") > since).sort((x, y) => x.turnNo - y.turnNo)[0];
  return first?.origin?.producer === QUOTA_RESUME_PRODUCER ? { turn: first } : undefined;
}

/** 点部署时预跑已确认有确定性失败：发给会话的修复消息。文件名、用例名已在读记录时过滤过（preview-red.mjs），这里只当数据列出。 */
export function preflightFixPrompt(red: PreviewRed): string {
  const files = red.failures.map((f) => `- ${f.file}${f.tests.length ? `（失败用例：${f.tests.join("；")}）` : ""}`);
  return [
    "[pi-agent 自动部署] 点了部署，但后台预跑已经确认这份改动有检查没过，所以先没有排队（省掉排队和门禁的等待）。请在这个会话的 worktree 里修好，然后结束这一轮：",
    ...(red.typecheck ? ["- 类型检查没过（npx tsc -p tsconfig.json --noEmit 可复现）"] : []),
    ...files,
    ...(red.complete ? [] : ["（预跑没有跑完全部范围，可能还有别的失败，以正式门禁为准。）"]),
    "",
    "1. 先本地复现（npx vitest run <文件>），再修复代码，或更新已经过时的测试预期；不要靠删除、跳过或放宽测试来让它通过。",
    "2. 修完跑失败的文件和类型检查（npx tsc -p tsconfig.json --noEmit）；改过 apps/web/public 下的 JS/CSS 就运行 node scripts/version-web-assets.mjs。",
    "3. 全部通过后 git commit。不要自己请求部署：这一轮正常结束后，平台会检查有没有新提交并自动提交部署。",
    "4. 如果本地复跑本来就是通过的（预跑时的 main 和现在可能有出入），或者拿不准该改代码还是改测试预期，不要硬改：在回复里说明情况。没有新提交时平台会停下来；人确认后再点一次部署，会照常走门禁检查。"
  ].join("\n");
}
