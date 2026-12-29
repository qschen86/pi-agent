/**
 * 自愈多模型风险评估的席位解析：
 * - 1 号位固定用 Pi 的默认模型配置（没配时回退 deepseek/deepseek-flash:high）；
 * - 2 号位按优先级（antigravity > codex）读取各 runtime 的默认模型配置，
 *   调用前先查额度快照：已耗尽的直接跳过不试，挑第 1 个可用的发起无副作用只读单轮评审；
 * - 所有备选都没有可用额度时交由 evaluateRisk 直接转人工。
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ModelInvocationPort, RoleModelConfig } from "@pi-agent/model-port";
import {
  summarizeUsage, type UsageRecord,
  readOnlyPermissionMode,
  stillExhaustedUntil,
  type RateLimitSnapshot,
  type RuntimeDriver,
  type RuntimeKind,
  type RuntimeProfile,
  type RuntimeSettings
} from "@pi-agent/runtime-sessions";
import { parseModelChoice } from "@pi-agent/schemas";
import { roleConfig, type RiskEvaluationPlan, type RiskReviewer } from "./policy.js";

/** 2 号位 runtime 优先级顺序：Antigravity > Codex。 */
export const RISK_BACKUP_RUNTIMES: readonly RuntimeKind[] = ["antigravity", "codex"];

const DEFAULT_PI_MODEL = "deepseek/deepseek-flash";
const DEFAULT_PI_EFFORT: NonNullable<RoleModelConfig["thinking"]> = "high";

export interface ResolvedRuntimeDefault {
  model: string;
  modelLabel?: string;
  effort?: string;
}

/** 按「运行时设置里的默认会话配置 → profile 默认模型 → 首个允许模型」解析某 runtime 的默认模型与推理强度。 */
export function resolveRuntimeDefaultModel(
  kind: RuntimeKind,
  profile: Pick<RuntimeProfile, "models"> | undefined,
  settings: Pick<RuntimeSettings, "enabledModelsByRuntime" | "defaultSessionByRuntime"> | undefined
): ResolvedRuntimeDefault | undefined {
  const saved = settings?.defaultSessionByRuntime?.[kind];
  const allowed = settings?.enabledModelsByRuntime?.[kind];
  const models = profile?.models ?? [];
  const isAllowed = (id: string) => !allowed || allowed.length === 0 || allowed.includes(id);

  let modelId: string | undefined;
  if (models.length) {
    const candidates = [
      saved?.model?.trim(),
      models.find((m) => m.isDefault)?.id,
      models.find((m) => isAllowed(m.id))?.id,
      models[0]?.id
    ];
    modelId = candidates.find((id): id is string => !!id && models.some((m) => m.id === id) && isAllowed(id))
      ?? candidates.find((id): id is string => !!id && models.some((m) => m.id === id));
  } else if (kind === "pi") {
    modelId = saved?.model?.trim() || DEFAULT_PI_MODEL;
  }

  if (!modelId) return undefined;
  const opt = models.find((m) => m.id === modelId);
  const rawEffort = saved?.effort?.trim() || opt?.defaultEffort?.trim() || undefined;
  const effort = rawEffort && opt?.efforts?.length && !opt.efforts.includes(rawEffort)
    ? (opt.defaultEffort && opt.efforts.includes(opt.defaultEffort) ? opt.defaultEffort : undefined)
    : rawEffort;

  return {
    model: modelId,
    ...(opt?.label ? { modelLabel: opt.label } : {}),
    ...(effort ? { effort } : {})
  };
}

function formatResetBeijing(ts: number): string {
  return new Date(ts).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

/**
 * 将订阅制 runtime 驱动包成无副作用的单轮 ModelInvocationPort：
 * - 空临时目录 + readOnlyRoom + 只读权限模式 + 拒绝全部工具审批；
 * - 发生底层调用失败（额度耗尽、认证失败、超时、驱动异常）后锁死本次端口，避免 invokeStructured 对耗尽账号二次重试；
 * - 仅在模型成功返回但 JSON 格式不合格时允许 invokeStructured 修复重试一次。
 */
export function createDriverModelPort(
  workspaceRoot: string,
  driver: RuntimeDriver,
  opts: { model: string; effort?: string; onRateLimit?: (s: Omit<RateLimitSnapshot, "identityScopeId" | "runtimeKind">) => void; purpose?: string }
): ModelInvocationPort {
  const purpose = opts.purpose ?? "自愈风险评估";
  let fatalCallError: Error | undefined;
  return {
    async complete(config, call) {
      if (fatalCallError) throw fatalCallError;
      const started = Date.now();
      const messages = new Map<string, string>();
      const records: UsageRecord[] = [];
      let effectiveModel: string | undefined;
      const workspace = join(workspaceRoot, randomUUID());
      mkdirSync(workspace, { recursive: true, mode: 0o700 });
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const rules = opts.purpose === "后台模型调用" ? "严格按要求输出，" : "只输出符合要求的 JSON，";
        const instructions = `${call.system}\n${rules}不要调用任何工具、不要读取文件、不要访问网络。`;
        const starting = driver.startTurn(
          {
            workspace,
            model: opts.model,
            ...(opts.effort ? { effort: opts.effort } : {}),
            clientMessageId: randomUUID(),
            // QoderCN 的 ACP 不接受 roleInstructions，任务约束需随首条输入传入。
            ...(driver.kind === "qodercn"
              ? { prompt: instructions + "\n\n" + call.prompt }
              : { prompt: call.prompt, roleInstructions: instructions }),
            // 看图评审（v4.30 P0-c）：模型端口收到的图片原样交给 runtime 驱动（Claude / Codex 都支持图片输入）
            ...(call.images?.length ? { images: call.images.map((i) => { const data = Buffer.from(i.bytes).toString("base64"); return { mimeType: i.mediaType, data, sha256: createHash("sha256").update(i.bytes).digest("hex") }; }) } : {}),
            readOnlyRoom: true,
            permissionMode: readOnlyPermissionMode(driver.kind)
          },
          {
            nativeSession(_id, info) { effectiveModel = info.effectiveModel; },
            nativeTurn() {},
            usage(record) { records.push(record); },
            rateLimit(s) { opts.onRateLimit?.(s); },
            status() {},
            event(event) {
              if (event.kind === "message" && event.role === "assistant" && event.text) {
                messages.set(event.key, event.text);
              }
            },
            async approval() { return { approve: false, reason: `${purpose}不允许工具操作` }; }
          }
        );
        const deadline = new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            void starting.then(handle => handle.interrupt()).catch(() => {});
            reject(new Error(`${driver.kind} ${purpose}调用超时`));
          }, config.timeoutMs);
          timeout.unref();
        });
        const result = await Promise.race([starting.then(handle => handle.done), deadline]);
        const text = [...messages.values()].join("\n").trim();
        if (result.status !== "completed" || result.terminalObserved !== true || !text) {
          const detail = result.reason || result.code || (text ? `状态 ${result.status}` : "未返回内容");
          throw new Error(`${driver.kind} 调用未完成（${detail}）`);
        }
        const t = summarizeUsage(records).totals;
        const usage = t.total !== undefined || t.input !== undefined || t.output !== undefined ? {
          input: t.input ?? 0, output: t.output ?? 0, reasoning: t.reasoningOutput,
          cacheRead: t.cachedInput ?? 0, cacheWrite: t.cacheCreation ?? 0, totalTokens: t.total ?? ((t.input ?? 0) + (t.output ?? 0))
        } : undefined;
        return { text, ...(usage ? { usage } : {}), durationMs: Date.now() - started, ...(effectiveModel ? { model: effectiveModel } : {}), stopReason: "stop" };
      } catch (e) {
        fatalCallError = e instanceof Error ? e : new Error(String(e));
        throw fatalCallError;
      } finally {
        if (timeout) clearTimeout(timeout);
        rmSync(workspace, { recursive: true, force: true });
      }
    }
  };
}

export interface RiskReviewerRuntimeDeps {
  piPort: ModelInvocationPort | undefined;
  workspaceRoot: string;
  settings: () => Pick<RuntimeSettings, "enabledModelsByRuntime" | "defaultSessionByRuntime">;
  profile: (kind: RuntimeKind) => RuntimeProfile | undefined;
  driver: (kind: RuntimeKind) => RuntimeDriver | undefined;
  readRateLimit: (kind: RuntimeKind, identityScopeId: string) => Promise<RateLimitSnapshot | undefined>;
  saveRateLimit?: (kind: RuntimeKind, identityScopeId: string, snapshot: Omit<RateLimitSnapshot, "identityScopeId" | "runtimeKind">) => void;
  now?: () => Date;
  backupOrder?: readonly RuntimeKind[];
}

/** 组装双模型风险评估的席位：1 号位读 Pi 默认模型，2 号位按顺位读取各 runtime 默认模型并预检额度。 */
export async function resolveRiskReviewers(deps: RiskReviewerRuntimeDeps): Promise<RiskEvaluationPlan> {
  const now = deps.now ?? (() => new Date());
  const settings = deps.settings();

  // 1 号位：Pi 默认模型配置（没配时退回 deepseek/deepseek-flash:high）
  const piDefault = resolveRuntimeDefaultModel("pi", deps.profile("pi"), settings);
  const piRawModel = piDefault?.model || DEFAULT_PI_MODEL;
  const piParsed = parseModelChoice(piRawModel);
  const piEffort = (piDefault?.effort || piParsed.effort || DEFAULT_PI_EFFORT) as RoleModelConfig["thinking"];
  const piConfig = roleConfig("selfHealRisk", { model: piParsed.ref, ...(piEffort ? { effort: piEffort } : {}) }, DEFAULT_PI_MODEL, DEFAULT_PI_EFFORT);
  const primary: RiskReviewer = deps.piPort
    ? { runtime: "pi", label: piParsed.ref, port: deps.piPort, config: piConfig }
    : { runtime: "pi", label: piParsed.ref, skipReason: "没有可用的 Pi 模型端口" };

  // 2 号位：按 runtime 顺位解析默认模型并预检额度
  const order = deps.backupOrder ?? RISK_BACKUP_RUNTIMES;
  const backups: RiskReviewer[] = [];
  for (const kind of order) {
    backups.push(await resolveRuntimeSeat(kind, deps, { role: "selfHealRisk" as RoleModelConfig["role"], promptVersion: "selfHealRisk@1", schemaVersion: "selfHealRisk@1", timeoutMs: 300_000, maxAttempts: 2 }));
  }

  return { primary, backups };
}

/** 一个订阅制 runtime 席位能不能用、用哪个模型：未登录 / 没默认模型 / 额度耗尽 / 驱动没就绪都给出跳过原因，不试。 */
export async function resolveRuntimeSeat(
  kind: RuntimeKind,
  deps: Pick<RiskReviewerRuntimeDeps, "workspaceRoot" | "settings" | "profile" | "driver" | "readRateLimit" | "saveRateLimit" | "now">,
  base: Pick<RoleModelConfig, "role" | "promptVersion" | "schemaVersion" | "timeoutMs" | "maxAttempts">,
  purpose?: string
): Promise<RiskReviewer> {
  const now = deps.now ?? (() => new Date());
  const profile = deps.profile(kind);
  if (!profile?.identity) return { label: kind, skipReason: "未检查连接或未登录" };
  const chosen = resolveRuntimeDefaultModel(kind, profile, deps.settings());
  if (!chosen) return { label: kind, skipReason: "没有可用的默认模型" };
  const label = `${kind}/${chosen.model}`;
  const quota = await deps.readRateLimit(kind, profile.identity.identityScopeId).catch(() => undefined);
  const exhaustedUntil = quota
    ? stillExhaustedUntil(quota, now().getTime(), { runtimeKind: kind, model: chosen.model, ...(chosen.modelLabel ? { modelLabel: chosen.modelLabel } : {}) })
    : undefined;
  if (exhaustedUntil) return { label, skipReason: `额度已耗尽（预计 ${formatResetBeijing(exhaustedUntil)} 重置）` };
  const driver = deps.driver(kind);
  if (!driver) return { label, skipReason: "运行时驱动未就绪" };
  const scopeId = profile.identity.identityScopeId;
  const port = createDriverModelPort(deps.workspaceRoot, driver, {
    model: chosen.model,
    ...(chosen.effort ? { effort: chosen.effort } : {}),
    ...(deps.saveRateLimit ? { onRateLimit: (s) => deps.saveRateLimit!(kind, scopeId, s) } : {}),
    ...(purpose ? { purpose } : {})
  });
  const config: RoleModelConfig = {
    ...base,
    provider: kind,
    model: chosen.model,
    ...(chosen.effort ? { thinking: chosen.effort as RoleModelConfig["thinking"] } : {})
  };
  return { runtime: kind, label, port, config };
}
