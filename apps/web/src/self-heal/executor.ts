/** 修复执行器：只在创建前择优；部署额度中断可按同一策略接力原 worktree。 */
import { DEFAULT_RUNTIME_PRIORITY, originOf, REQUIRED_FOR_CREATE, RUNTIME_KINDS, type CreateInput, type RuntimeKind, type RuntimeSessionManager } from "@pi-agent/runtime-sessions";
import { filterQuotaWindowsForModel } from "../../../../packages/runtime-sessions/src/quota-resume.js";
import { chooseModel, type BackgroundModels, type Scene } from "../background-models.js";
import { resolveRuntimeDefaultModel } from "./risk-reviewers.js";
import type { LaunchInput } from "./service.js";
import type { ProviderBalance } from "../runtime-routes.js";
import { QUOTA_RESERVE_MARK } from "./budget.js";

type Runtime = Pick<RuntimeSessionManager, "settings" | "profile" | "refreshRateLimit" | "preflightCreate" | "create"> & {
  store: Pick<RuntimeSessionManager["store"], "operationByKey" | "binding" | "rateLimits">;
};

type LaunchDeps = {
  backgroundModels?: BackgroundModels; scene?: Scene;
  runtime: Runtime; workspace: string;
  balances: (providers: string[]) => Promise<ProviderBalance[]>;
  log: (message: string) => void;
  now?: () => number;
  execute?: (input: CreateInput) => Promise<Launched>;
};
type Launched = { sessionId: string; runtime?: string; model?: string; requestedModel?: string; effort?: string };

export async function launchSelfHealFix(input: LaunchInput, deps: LaunchDeps): Promise<Launched> {
  return launchPrioritizedSession({
    idempotencyKey: `self-heal-${input.purpose ? `${input.purpose}-` : ""}${input.findingId}-${input.attempt ?? 1}`,
    title: input.title, prompt: input.prompt, internal: true, label: "修复", actor: "self-heal",
    origin: originOf("harness.self-heal", input.noteId ? { causedBy: `note:${input.noteId}` } : {}),
    ...(input.noteId ? { noteId: input.noteId } : {}),
    ...(input.excludeRuntimes ? { excludeRuntimes: input.excludeRuntimes } : {}),
    ...(input.quotaCeilingPct !== undefined ? { quotaCeilingPct: input.quotaCeilingPct } : {})
  }, deps);
}

/**
 * 平台代办会话：按运行时优先级、可执行状态、已启用模型与额度择优，开在独立 worktree 里、免工具审批。
 * 自愈修复与官网同步共用；internal 会话不进会话列表，需要人参与（等确认）的任务传 internal: false。
 */
export async function launchPrioritizedSession(spec: {
  idempotencyKey: string; title: string; prompt: string; internal: boolean; label: string; actor: string;
  origin: CreateInput["origin"]; noteId?: string; excludeRuntimes?: string[];
  /** 订阅额度用到这个百分比就不再开新会话（自愈每日预算，给用户留额度）；不传不限 */
  quotaCeilingPct?: number;
}, deps: LaunchDeps): Promise<Launched> {
  const { runtime } = deps;
  const input = spec;
  const idempotencyKey = spec.idempotencyKey;
  // 先认领已有创建操作；模型/额度/优先级的变化不能导致同一次修复重复创建。
  const previous = runtime.store.operationByKey(idempotencyKey);
  if (previous) {
    const binding = runtime.store.binding(previous.platformSessionId);
    if (previous.kind !== "create" || !binding) throw new Error("自愈创建操作记录不完整，暂时不可用，等待对账");
    return { sessionId: binding.platformSessionId, ...(binding.runtimeKind ? { runtime: binding.runtimeKind } : {}), ...(binding.effectiveModel ? { model: binding.effectiveModel } : {}), ...(binding.requestedModel ? { requestedModel: binding.requestedModel } : {}), ...(binding.effectiveEffort || binding.requestedEffort ? { effort: binding.effectiveEffort || binding.requestedEffort } : {}) };
  }
  const settings = runtime.settings();
  const disabledSet = new Set(settings.newSessionPreferences?.disabledRuntimes ?? []);
  const configured = deps.scene && deps.backgroundModels?.order(deps.scene);
  const order = configured?.map(c => c.runtime) ?? [...new Set([...(settings.newSessionPreferences?.runtimePriority ?? []), ...DEFAULT_RUNTIME_PRIORITY])]
    .filter((kind) => RUNTIME_KINDS.includes(kind));
  const started = Date.now();
  const reasons: string[] = [];
  const record = (ok: boolean, kind = "", model?: string) => {
    if (deps.scene) deps.backgroundModels?.record(deps.scene, started, kind, model, reasons, ok);
  };
  const skipped: string[] = [];
  let reserved = false;
  const skip = (kind: RuntimeKind, reason: string) => {
    reasons.push(kind + " " + (/额度|余额/.test(reason) ? "额度或余额不足" : "未通过创建检查"));
    skipped.push(`${kind}：${reason}`);
    deps.log(`${spec.label}执行器跳过 ${kind}：${reason}`);
  };
  for (const kind of order) {
    if (disabledSet.has(kind)) { skip(kind, "已在设置中停用"); continue; }
    if (spec.excludeRuntimes?.includes(kind)) { skip(kind, "上一个会话因额度或服务问题中断，本次换用其他运行时"); continue; }
    const profile = runtime.profile(kind);
    if (!profile || profile.state !== "executable" || !profile.identity) { skip(kind, profile?.stateReason || "尚未就绪"); continue; }
    const missing = REQUIRED_FOR_CREATE.filter((c) => profile.capabilities[c]?.status !== "supported");
    if (missing.length) { skip(kind, `缺少能力 ${missing.join("、")}`); continue; }
    const choice = configured?.find(c => c.runtime === kind);
    const chosen = choice ? chooseModel(choice, profile, settings) : resolveRuntimeDefaultModel(kind, profile, settings);
    const allowed = settings.enabledModelsByRuntime?.[kind];
    if (!chosen || (allowed && !allowed.includes(chosen.model))) { skip(kind, "没有已启用的默认模型"); continue; }
    if (kind === "pi") {
      const provider = chosen.model.split("/")[0]!;
      const balances = await deps.balances([provider]).catch(() => []);
      const balance = balances.find((b) => b.provider === provider)?.balance;
      const amounts = balance?.status === "ok" ? (balance.amounts ?? []).filter((a) => !/^累计/.test(a.label)) : [];
      if (amounts.length && amounts.every((a) => a.value <= 0)) { skip(kind, `${provider} 余额已耗尽`); continue; }
      if (!amounts.length) deps.log(`${spec.label}执行器 pi/${provider}：余额未知，按可执行状态尝试`);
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
      // 自愈的每日预算：订阅额度用到上限（默认 60%）就不再开新会话，剩下的给用户自己用
      const ceiling = input.quotaCeilingPct;
      if (ceiling !== undefined && ceiling < 100) {
        const over = windows.map((w) => (w.usedPercent != null && Date.parse(w.resetsAt ?? "") > now ? Math.round(w.usedPercent) >= ceiling : false));
        if (over.length && (kind === "qodercn" ? over.every(Boolean) : over.some(Boolean))) { reserved = true; skip(kind, `订阅额度已用到 ${ceiling}% 以上，${QUOTA_RESERVE_MARK}`); continue; }
      }
      if (!windows.length) deps.log(`${spec.label}执行器 ${kind}：未读到所选模型额度，按可执行状态尝试`);
    }
    const create: CreateInput = {
      idempotencyKey, runtimeKind: kind, workspace: deps.workspace, prompt: input.prompt, title: input.title,
      ...(spec.internal ? { internal: true as const } : {}), attachmentIds: [], worktree: true, confirmedProfileVersion: profile.checkedAt,
      // 夜间执行沿用原修复入口的免人工工具审批语义。
      permissionMode: kind === "codex" ? "full-access" : kind === "pi" ? "pi-native" : "bypassPermissions",
      model: chosen.model, ...(chosen.effort ? { effort: chosen.effort } : {}),
      ...(input.noteId ? { noteRef: { noteId: input.noteId } } : {}),
      origin: spec.origin
    };
    try { runtime.preflightCreate(create); }
    catch (e) { skip(kind, (e as Error).message); continue; }
    deps.log(`${spec.label}执行器选择 ${kind}/${chosen.model}${chosen.effort ? `（${chosen.effort}）` : ""}；按运行时优先级，跳过 ${skipped.length} 项`);
    // 创建可能已产生副作用，失败不在这里切换运行时，交由平台对账和原有重试处理。
    try {
      const launched = deps.execute ? await deps.execute(create) : await runtime.create(create, spec.actor).then(({ session }) => ({
        sessionId: session.platformSessionId, runtime: kind, requestedModel: chosen.model,
        ...(session.effectiveModel ? { model: session.effectiveModel } : {}), ...(chosen.effort ? { effort: chosen.effort } : {})
      }));
      record(true, kind, launched.model ?? chosen.model);
      return launched;
    } catch (e) {
      reasons.push(kind + " 创建失败");
      record(false, kind, chosen.model);
      throw e;
    }
  }
  record(false);
  // 有运行时是因为「给用户留的额度」被跳过的：说清楚，自愈据此排到明天而不是记失败（其余运行时不可用也一样是等）
  throw new Error(reserved ? `${QUOTA_RESERVE_MARK}：${skipped.join("；")}` : `${spec.label}运行时暂时不可用，等待恢复后重试：${skipped.join("；")}`);
}
