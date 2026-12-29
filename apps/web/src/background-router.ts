import { RUNTIME_KINDS, stillExhaustedUntil, type RuntimeSessionManager } from "@pi-agent/runtime-sessions";
import { parseModelChoice } from "@pi-agent/schemas";
import type { ModelInvocationPort, RoleModelConfig } from "@pi-agent/model-port";
import { BackgroundModels, chooseModel, sceneOf, type Choice, type Scene } from "./background-models.js";
import type { ProviderBalance } from "./runtime-routes.js";
import { createDriverModelPort } from "./self-heal/risk-reviewers.js";
import type { RiskEvaluationPlan, RiskReviewer, ReviewKind } from "./self-heal/policy.js";

type Runtime = Pick<RuntimeSessionManager, "profile" | "settings" | "drivers" | "refreshRateLimit"> & {
  store: Pick<RuntimeSessionManager["store"], "rateLimits">;
};
type Dependencies = {
  runtime: () => Runtime;
  pi: ModelInvocationPort;
  guard: (port: ModelInvocationPort) => ModelInvocationPort;
  workspaceRoot: string;
  balances: (providers: string[]) => Promise<ProviderBalance[]>;
};
function reason(error: unknown) {
  const detail = String(error);
  if (/timeout|timed out|超时/i.test(detail)) return "超时";
  if (/quota|rate limit|429|额度|余额/i.test(detail)) return "额度或余额不足";
  if (/auth|401|登录/i.test(detail)) return "登录失效";
  return "调用失败";
}

export class BackgroundRouter implements ModelInvocationPort {
  constructor(readonly models: BackgroundModels, private deps: Dependencies) {}

  reviewCacheKey(config: RoleModelConfig) {
    const id = sceneOf(config);
    if (!id) return;
    const { planId, order } = this.models.routing(id);
    return { planId, order };
  }

  canCombine() {
    try { return JSON.stringify(this.models.order("quickReply")) === JSON.stringify(this.models.order("turnDigest")); }
    catch { return false; } // 分开请求，各自收到配置错误。
  }

  private async seat(choice: Choice, base: RoleModelConfig, images: boolean): Promise<RiskReviewer> {
    const runtime = this.deps.runtime();
    const kind = choice.runtime;
    const profile = runtime.profile(kind);
    const skip = (skipReason: string) => ({ runtime: kind, label: kind, skipReason });
    if (!profile?.identity || profile.state !== "executable") return skip("未登录或未就绪");
    const chosen = chooseModel(choice, profile, runtime.settings(), images);
    if (!chosen) return skip(images ? "模型不可用或不支持图片" : "模型或推理强度不可用");
    const { model, effort } = chosen;
    const thinking = effort as RoleModelConfig["thinking"];
    if (kind === "pi") {
      const { ref } = parseModelChoice(model);
      const [provider, ...rest] = ref.split("/");
      const balance = (await this.deps.balances([provider]).catch(() => [] as ProviderBalance[])).find(b => b.provider === provider)?.balance;
      const amounts = balance?.status === "ok" ? balance.amounts?.filter(a => !/^累计/.test(a.label)) : undefined;
      if (amounts?.length && amounts.every(a => a.value <= 0)) return skip("余额已耗尽");
      return { runtime: kind, label: ref, port: this.deps.pi, config: { ...base, provider, model: rest.join("/"), thinking } };
    }
    const scope = profile.identity.identityScopeId;
    const quota = await runtime.refreshRateLimit(kind, { automatic: true }).catch(() => runtime.store.rateLimits()[scope]);
    if (quota && stillExhaustedUntil(quota, Date.now(), { runtimeKind: kind, model, modelLabel: chosen.modelLabel })) return skip("额度已耗尽");
    const driver = runtime.drivers[kind];
    if (!driver) return skip("驱动未就绪");
    const port = createDriverModelPort(this.deps.workspaceRoot, driver, { model, effort, purpose: "后台模型调用" });
    return { runtime: kind, label: kind + "/" + model, port: this.deps.guard(port), config: { ...base, provider: kind, model, thinking } };
  }

  async complete(config: RoleModelConfig, call: Parameters<ModelInvocationPort["complete"]>[1], original = this.deps.pi) {
    const id = sceneOf(config);
    if (!id || call.explicitModel) return original.complete(config, call);
    const order = this.models.order(id);
    const start = Date.now();
    const reasons: string[] = [];
    const combined = config.promptVersion.startsWith("turn-assist@");
    let runtime = "pi", model = config.provider + "/" + config.model;
    const log = (ok: boolean, response?: Awaited<ReturnType<ModelInvocationPort["complete"]>>) => {
      this.models.record(id, start, runtime, model, reasons, ok, response);
      if (combined) this.models.record("turnDigest", start, runtime, model, reasons, ok, response && { ...response, usage: undefined });
    };
    if (!order) {
      try {
        const result = await original.complete(config, call);
        log(true, result);
        return result;
      } catch (e) { reasons.push(reason(e)); log(false); throw e; }
    }
    for (const choice of order) {
      runtime = choice.runtime;
      model = choice.model ?? "";
      try {
        const seat = await this.seat(choice, config, !!call.images?.length);
        if (!seat.port || !seat.config) { reasons.push(runtime + " " + seat.skipReason); continue; }
        model = seat.config.model;
        const result = await seat.port.complete(seat.config, call);
        if (!result.text?.trim() || result.stopReason === "error" || result.stopReason === "aborted") throw Error("调用失败");
        log(true, result);
        return { ...result, model: result.model || model,
          route: { runtime, requestedModel: seat.label, effort: seat.config.thinking } };
      } catch (e) { reasons.push(runtime + " " + reason(e)); }
    }
    log(false);
    throw Error("配置的 Runtime 均不可用：" + reasons.join("，"));
  }

  // 评审需要保留实际席位身份和原有的逐票结构校验，不能把两个投票合并为一次补全。
  async seats(id: Scene, base: RoleModelConfig, images: boolean) {
    const order = this.models.order(id);
    if (!order) return;
    return this.resolveSeats(id, base, images, order);
  }

  private async resolveSeats(id: Scene, base: RoleModelConfig, images: boolean, order: Choice[]) {
    const resolved = await Promise.all(order.map(choice => this.seat(choice, base, images)));
    return this.observeSeats(id, resolved, true);
  }

  observeSeats(id: Scene, seats: RiskReviewer[], configured = false): RiskReviewer[] {
    const failures = new Map<number, string>();
    const list = seats.map((seat, index) => {
      const port = seat.port;
      const kind = seat.runtime ?? seat.config?.provider ?? "";
      if (!port || !seat.config || seat.skipReason) {
        const detail = seat.skipReason ?? "";
        failures.set(index, kind + " " + (/额度|余额/.test(detail) ? "额度或余额不足" : /图片|看图/.test(detail) ? "不支持图片" : "未就绪"));
        return seat;
      }
      const prior = () => [...failures].filter(([i]) => i < index).map(([, why]) => why);
      const observed: ModelInvocationPort = { complete: async (config, call) => {
        const started = Date.now();
        try {
          const result = await port.complete(config, call);
          this.models.record(id, started, kind, config.model, prior(), true, result);
          if (!configured) return result;
          return { ...result, model: result.model || config.model,
            route: { runtime: kind, requestedModel: seat.label, effort: config.thinking } };
        } catch (e) {
          const why = kind + " " + reason(e);
          failures.set(index, why);
          this.models.record(id, started, kind, config.model, [...prior(), why], false);
          throw e;
        }
      } };
      return { ...seat, port: observed };
    });
    if (failures.size === seats.length) this.models.record(id, Date.now(), "", undefined, [...failures.values()], false);
    return list;
  }

  /** 原策略已选定评审模型。验收只核实该席能否收图，不替换为其他模型。 */
  private checkImageSeat(seat: RiskReviewer): RiskReviewer {
    if (!seat.port || !seat.config || seat.skipReason) return seat;
    const kind = RUNTIME_KINDS.find(k => k === seat.runtime);
    const runtime = this.deps.runtime();
    const profile = kind && runtime.profile(kind);
    const model = kind === "pi" ? `${seat.config.provider}/${seat.config.model}` : seat.config.model;
    if (kind && profile?.identity && profile.state === "executable" && chooseModel({ runtime: kind, model }, profile, runtime.settings(), true)) return seat;
    return { runtime: seat.runtime, label: seat.label, skipReason: "模型不可用或不支持图片" };
  }

  async reviewers(kind: ReviewKind, original: () => Promise<RiskEvaluationPlan>, images = false): Promise<RiskEvaluationPlan> {
    const { order, secondary } = this.models.routing(kind);
    const originalSeats = (seats: RiskReviewer[]) => this.observeSeats(kind, images ? seats.map(s => this.checkImageSeat(s)) : seats);
    if (!secondary) {
      const plan = await original();
      const first = originalSeats([plan.primary]);
      return { primary: first[0], ...(images ? { primaryOrder: first } : {}), backups: originalSeats(plan.backups) };
    }
    const base: RoleModelConfig = { role: "selfHealRisk" as RoleModelConfig["role"], model: "", provider: "",
      promptVersion: "selfHealRisk@1", schemaVersion: "selfHealRisk@1", timeoutMs: 300_000, maxAttempts: 2 };
    const first = order ? await this.resolveSeats(kind, base, images, order) : originalSeats([(await original()).primary]);
    const backups = await this.resolveSeats(kind, base, images, secondary);
    return { primary: first[0], primaryOrder: first, backups };
  }
}
