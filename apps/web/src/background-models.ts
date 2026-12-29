import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { RUNTIME_KINDS, RuntimeError, type RuntimeKind, type RuntimeProfile, type RuntimeSettings } from "@pi-agent/runtime-sessions";
import type { ModelResponse } from "@pi-agent/model-port";
import { catalogModel, parseModelChoice } from "@pi-agent/schemas";
import { defaultConfig } from "./background-model-defaults.js";
import { DEEPSEEK_PRICES, deepSeekCostUsd, deepSeekModelId } from "./deepseek-usage.js";
import { resolveRuntimeDefaultModel } from "./self-heal/risk-reviewers.js";
import {
  initialPolicy, modules, object, originalPlan, planFor, planIdFor, readPolicy, scenes, validatePolicy,
  type Choice, type Policy, type Scene
} from "./background-model-policy.js";
export { modules, scenes, sceneOf, validatePolicy, type Choice, type ModelPlan, type Policy, type Scene } from "./background-model-policy.js";

export function chooseModel(choice: Choice, profile: RuntimeProfile, settings: RuntimeSettings, images = false) {
  const kind = choice.runtime;
  const fallback = resolveRuntimeDefaultModel(kind, profile, settings);
  const model = choice.model ?? fallback?.model;
  const option = profile.models.find(m => m.id === model);
  const allowed = settings.enabledModelsByRuntime?.[kind];
  if (!model || !option || (allowed && !allowed.includes(model))) return;
  const pi = kind === "pi" ? parseModelChoice(model) : undefined;
  if (pi && !pi.ref.includes("/")) return;
  const entry = pi && catalogModel(pi.ref);
  const inputs = option.inputModalities ?? entry?.input;
  if (images && (profile.capabilities.imageInput?.status === "unsupported" || (inputs?.length && !inputs.includes("image")) ||
    (!inputs?.length && profile.capabilities.imageInput?.status !== "supported"))) return;
  const effort = choice.effort ?? pi?.effort ?? (model === fallback?.model ? fallback.effort : option.defaultEffort);
  if (choice.effort && !option.efforts?.includes(choice.effort)) return;
  return { model, effort, modelLabel: option.label };
}

function save(file: string, data: unknown) {
  const temp = file + "." + process.pid + ".tmp";
  writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
  renameSync(temp, file);
}
interface Sample { at: number; durationMs: number; runtime: string; model?: string; ok: boolean; reasons: string[]; tokens?: number; costUsd?: number }
export class BackgroundModels {
  private policy = initialPolicy();
  private revision = 0;
  private invalid = false;
  private recent: Partial<Record<Scene, Sample[]>> = {};
  private readonly file: string;
  private readonly stats: string;
  constructor(dir: string, private runtime: () => { settings(): RuntimeSettings; profile(k: RuntimeKind): RuntimeProfile | undefined }) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, "routing.json");
    this.stats = dir;
    if (existsSync(this.file)) {
      try {
        const saved = readPolicy(JSON.parse(readFileSync(this.file, "utf8")));
        this.policy = saved.policy;
        this.revision = saved.revision;
      } catch { this.invalid = true; console.error("后台模型配置损坏，暂停路由，等待重新保存"); }
    }
    for (const { id } of scenes) {
      const file = this.sampleFile(id);
      if (!existsSync(file)) continue;
      try {
        const rows = JSON.parse(readFileSync(file, "utf8"));
        if (Array.isArray(rows)) this.recent[id] = rows.filter(r => r && Array.isArray(r.reasons) && Number.isFinite(r.durationMs)).slice(0, 100);
      } catch { /* 单个场景的统计损坏不影响路由 */ }
    }
  }
  private sampleFile(id: Scene) {
    return join(this.stats, id + ".recent.json");
  }
  // 一次取出主、复审队列，避免异步检查期间的修改让两席使用不同版本。
  routing(id: Scene) {
    if (this.invalid) throw Error("后台模型配置损坏，请重新保存");
    const plan = planFor(this.policy, id);
    const order = plan?.order === "original" ? undefined : plan?.order;
    return structuredClone({ planId: plan?.id ?? originalPlan.id, order, secondary: plan?.secondary ?? order });
  }
  order(id: Scene) {
    return this.routing(id).order;
  }
  private checkRevision(revision: unknown) {
    if (!Number.isSafeInteger(revision)) throw Error("缺少有效的配置版本");
    if (revision !== this.revision) throw new RuntimeError("配置已变化，请刷新后重试", 409, "RT_CONFLICT");
  }
  assign(body: unknown) {
    if (this.invalid) throw Error("后台模型配置损坏，请先重新保存完整配置");
    if (!object(body)) throw Error("缺少场景分配");
    this.checkRevision(body.revision);
    const { sceneIds, planId } = body;
    if (typeof planId !== "string" || !Array.isArray(sceneIds) || !sceneIds.length ||
        sceneIds.some(id => !scenes.some(s => s.id === id)) || new Set(sceneIds).size !== sceneIds.length) {
      throw Error("请指定目标配置和不重复的有效场景");
    }
    const policy = structuredClone(this.policy);
    for (const id of sceneIds as Scene[]) {
      if (planId === originalPlan.id) delete policy.assignments[id];
      else policy.assignments[id] = planId;
    }
    return this.update({ revision: body.revision, policy });
  }
  update(body: unknown) {
    if (!object(body) || !Object.hasOwn(body, "policy")) throw Error("缺少配置");
    this.checkRevision(body.revision);
    const { policy } = body;
    validatePolicy(policy, this.policy.plans.find(p => p.name === originalPlan.name)?.id);
    this.checkChanges(policy);
    const next = structuredClone(policy);
    save(this.file, { version: 2, revision: this.revision + 1, policy: next });
    this.revision++;
    this.invalid = false;
    this.policy = next;
    return this.view();
  }
  private checkChanges(next: Policy) {
    const rt = this.runtime();
    const settings = rt.settings();
    const previous = new Map(this.policy.plans.map(p => [p.id, p]));
    const assigned = new Set(Object.values(this.policy.assignments));
    for (const id of assigned) {
      if (id !== originalPlan.id && !next.plans.some(p => p.id === id)) throw Error("请先移走关联场景，再删除配置方案");
    }
    for (const plan of next.plans) {
      const old = previous.get(plan.id);
      const changed = !old || !isDeepStrictEqual(old.order, plan.order) || !isDeepStrictEqual(old.secondary, plan.secondary);
      const affected = scenes.filter(s => next.assignments[s.id] === plan.id && (changed || this.policy.assignments[s.id] !== plan.id));
      // 其他方案中暂时离线、停用的模型不能阻止本次编辑或移出场景。
      if (!changed && !affected.length) continue;
      const primary = plan.order === "original" ? [] : plan.order;
      for (const choice of [...primary, ...(plan.secondary ?? [])]) {
        if (!choice.model && !choice.effort) continue;
        const profile = rt.profile(choice.runtime);
        if (!profile || !chooseModel(choice, profile, settings)) throw Error("请选择已启用的模型和支持的推理强度");
      }
      if (affected.some(s => s.dual) || plan.secondary) {
        const first: Choice[] = plan.order === "original" ? [{ runtime: "pi" }] : primary;
        const second = plan.secondary ?? primary;
        if (!first.some(a => second.some(b => a.runtime !== b.runtime && (!a.model || !b.model || a.model !== b.model)))) {
          throw Error("双模型评审需要两个独立的运行时和模型");
        }
      }
      if (affected.some(s => s.requiresImages) && !primary.some(choice => {
        const profile = rt.profile(choice.runtime);
        return profile && chooseModel(choice, profile, settings, true);
      })) throw Error("所选场景需要至少一个支持图片的可用模型");
    }
  }
  record(id: Scene, started: number, runtime: string, model: string | undefined, reasons: string[], ok: boolean, response?: ModelResponse) {
    const at = Date.now();
    const actual = response?.model || model;
    const usage = response?.usage;
    const sample: Sample = { at, durationMs: at - started, runtime, model: actual, reasons, ok, tokens: usage?.totalTokens,
      costUsd: usage && actual && Object.hasOwn(DEEPSEEK_PRICES, deepSeekModelId(actual)) ? deepSeekCostUsd(actual, usage, new Date(at)) : undefined };
    try {
      this.recent[id] = [sample, ...(this.recent[id] ?? [])].slice(0, 100);
      save(this.sampleFile(id), this.recent[id]);
    } catch { console.warn("后台模型调用统计未能保存"); }
  }
  view() {
    const rt = this.runtime();
    const settings = rt.settings();
    const counts = Object.fromEntries([...this.policy.plans, originalPlan].map(p => [p.id, 0]));
    for (const { id } of scenes) counts[planIdFor(this.policy, id)]++;
    return { revision: this.revision, invalid: this.invalid, policy: structuredClone(this.policy), modules,
      originalPlan, counts,
      runtimes: RUNTIME_KINDS.map(runtime => {
        const p = rt.profile(runtime);
        const enabled = settings.enabledModelsByRuntime?.[runtime];
        return { runtime, state: p?.state, models: p?.models.filter(m => !enabled || enabled.includes(m.id)) ?? [] };
      }),
      scenes: scenes.map(s => {
        const rows = this.recent[s.id] ?? [];
        const sum = (key: "tokens" | "costUsd") => rows.some(r => r[key] != null) ? rows.reduce((n, r) => n + (r[key] ?? 0), 0) : null;
        const planId = planIdFor(this.policy, s.id);
        return { ...s, planId, defaultConfig: planId === originalPlan.id ? defaultConfig(s.id) : undefined,
          stats: { calls: rows.length, last: rows[0], successRate: rows.length ? rows.filter(r => r.ok).length / rows.length : null,
            averageMs: rows.length ? Math.round(rows.reduce((n, r) => n + r.durationMs, 0) / rows.length) : null,
            tokens: sum("tokens"), costUsd: sum("costUsd"), fallbacks: rows.filter(r => r.ok && r.reasons.length).length,
            reasons: rows.flatMap(r => r.reasons) } };
      }) };
  }
}
