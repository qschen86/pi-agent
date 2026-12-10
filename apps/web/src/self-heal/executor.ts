/** 修复执行器：只在创建前择优；已创建的会话始终沿用原运行时。 */
import { DEFAULT_RUNTIME_PRIORITY, originOf, REQUIRED_FOR_CREATE, RUNTIME_KINDS, type CreateInput, type RuntimeKind, type RuntimeSessionManager } from "@pi-agent/runtime-sessions";
import { filterQuotaWindowsForModel } from "../../../../packages/runtime-sessions/src/quota-resume.js";
import { resolveRuntimeDefaultModel } from "./risk-reviewers.js";
import type { LaunchInput } from "./service.js";
import type { ProviderBalance } from "../runtime-routes.js";

type Runtime = Pick<RuntimeSessionManager, "settings" | "profile" | "refreshRateLimit" | "preflightCreate" | "create"> & {
  store: Pick<RuntimeSessionManager["store"], "operationByKey" | "binding" | "rateLimits">;
};

export async function launchSelfHealFix(input: LaunchInput, deps: {
  runtime: Runtime; workspace: string;
  balances: (providers: string[]) => Promise<ProviderBalance[]>;
  log: (message: string) => void;
  now?: () => number;
}): Promise<{ sessionId: string; runtime?: string; model?: string; requestedModel?: string; effort?: string }> {
  const { runtime } = deps;
  const idempotencyKey = `self-heal-${input.purpose ? `${input.purpose}-` : ""}${input.findingId}-${input.attempt ?? 1}`;
  // 先认领已有创建操作；模型/额度/优先级的变化不能导致同一次修复重复创建。
  const previous = runtime.store.operationByKey(idempotencyKey);
  if (previous) {
    const binding = runtime.store.binding(previous.platformSessionId);
    if (previous.kind !== "create" || !binding) throw new Error("自愈创建操作记录不完整，暂时不可用，等待对账");
    return { sessionId: binding.platformSessionId, ...(binding.runtimeKind ? { runtime: binding.runtimeKind } : {}), ...(binding.effectiveModel ? { model: binding.effectiveModel } : {}), ...(binding.requestedModel ? { requestedModel: binding.requestedModel } : {}), ...(binding.effectiveEffort || binding.requestedEffort ? { effort: binding.effectiveEffort || binding.requestedEffort } : {}) };
  }
  const settings = runtime.settings();
  const order = [...new Set([...(settings.newSessionPreferences?.runtimePriority ?? []), ...DEFAULT_RUNTIME_PRIORITY])]
    .filter((kind) => RUNTIME_KINDS.includes(kind));
  const skipped: string[] = [];
  const skip = (kind: RuntimeKind, reason: string) => {
    skipped.push(`${kind}：${reason}`);
    deps.log(`修复执行器跳过 ${kind}：${reason}`);
  };
  for (const kind of order) {
    if (input.excludeRuntimes?.includes(kind)) { skip(kind, "上一个会话因额度或服务问题中断，本次换用其他运行时"); continue; }
    const profile = runtime.profile(kind);
    if (!profile || profile.state !== "executable" || !profile.identity) { skip(kind, profile?.stateReason || "尚未就绪"); continue; }
    const missing = REQUIRED_FOR_CREATE.filter((c) => profile.capabilities[c]?.status !== "supported");
    if (missing.length) { skip(kind, `缺少能力 ${missing.join("、")}`); continue; }
    const chosen = resolveRuntimeDefaultModel(kind, profile, settings);
    const allowed = settings.enabledModelsByRuntime?.[kind];
    if (!chosen || (allowed && !allowed.includes(chosen.model))) { skip(kind, "没有已启用的默认模型"); continue; }
    if (kind === "pi") {
      const provider = chosen.model.split("/")[0]!;
      const balances = await deps.balances([provider]).catch(() => []);
      const balance = balances.find((b) => b.provider === provider)?.balance;
      const amounts = balance?.status === "ok" ? (balance.amounts ?? []).filter((a) => !/^累计/.test(a.label)) : [];
      if (amounts.length && amounts.every((a) => a.value <= 0)) { skip(kind, `${provider} 余额已耗尽`); continue; }
      if (!amounts.length) deps.log(`修复执行器 pi/${provider}：余额未知，按可执行状态尝试`);
    } else {
      const quota = await runtime.refreshRateLimit(kind).catch(() => runtime.store.rateLimits()[profile.identity!.identityScopeId]);
      const windows = filterQuotaWindowsForModel(quota, { runtimeKind: kind, model: chosen.model, ...(chosen.modelLabel ? { modelLabel: chosen.modelLabel } : {}) });
      const now = deps.now?.() ?? Date.now();
      const exhausted = windows.map((w) => {
        const reset = Date.parse(w.resetsAt ?? "");
        if (reset <= now) return false;
        const used = w.usedPercent;
        if (used == null) return false;
        return Math.round(used) >= 100 || ((w.windowMinutes === 10080 || w.label === "周窗口") && used > 99 && !(reset - now <= 3_600_000));
      });
      // Qoder 的套餐和加量包叠加，任意一个池可用即可；其他订阅任一窗口耗尽即跳过。
      if (exhausted.length && (kind === "qodercn" ? exhausted.every(Boolean) : exhausted.some(Boolean))) { skip(kind, "所选模型额度已耗尽，等待重置"); continue; }
      if (!windows.length) deps.log(`修复执行器 ${kind}：未读到所选模型额度，按可执行状态尝试`);
    }
    const create: CreateInput = {
      idempotencyKey, runtimeKind: kind, workspace: deps.workspace, prompt: input.prompt, title: input.title,
      internal: true, attachmentIds: [], worktree: true, confirmedProfileVersion: profile.checkedAt,
      // 夜间执行沿用原修复入口的免人工工具审批语义。
      permissionMode: kind === "codex" ? "full-access" : kind === "pi" ? "pi-native" : "bypassPermissions",
      model: chosen.model, ...(chosen.effort ? { effort: chosen.effort } : {}),
      ...(input.noteId ? { noteRef: { noteId: input.noteId } } : {}),
      origin: originOf("harness.self-heal", input.noteId ? { causedBy: `note:${input.noteId}` } : {})
    };
    try { runtime.preflightCreate(create); }
    catch (e) { skip(kind, (e as Error).message); continue; }
    deps.log(`修复执行器选择 ${kind}/${chosen.model}${chosen.effort ? `（${chosen.effort}）` : ""}；按运行时优先级，跳过 ${skipped.length} 项`);
    // 创建可能已产生副作用，失败不在这里切换运行时，交由平台对账和原有重试处理。
    const created = await runtime.create(create, "self-heal");
    return { sessionId: created.session.platformSessionId, runtime: kind, requestedModel: chosen.model, ...(created.session.effectiveModel ? { model: created.session.effectiveModel } : {}), ...(chosen.effort ? { effort: chosen.effort } : {}) };
  }
  throw new Error(`修复运行时暂时不可用，等待恢复后重试：${skipped.join("；")}`);
}
