/**
 * 回合门禁结果（结束卡第二行「开发 / 设计」计数的数据源）。
 *
 * 每道回合结束门禁不论过没过都在本轮执行结束事件（turn-status）上记一条，按 id 覆盖；
 * 后台门禁（视觉评审、原型验收、界面检查后台补查）先记 running，跑完再改成结果。
 * 「本轮完成」以门禁全部跑完为准：没有 running 且平台核验结束（completionPending=false）时记 gatesSettledAt。
 */
import type { ProjectedEvent } from "./types.js";

export type TurnGateId =
  | "memory" | "deliverables" | "boundary"
  | "design-drift" | "ui-report" | "design-polish" | "design-mwg" | "design-review" | "design-candidate";
/** passed=通过；failed=没通过（补救用尽 / 群聊不续轮）；advisory=只提醒不拦且发现问题；running=后台还在跑；skipped=没能运行 */
export type TurnGateState = "passed" | "failed" | "advisory" | "running" | "skipped";

export interface TurnGate {
  id: TurnGateId;
  group: "dev" | "design";
  label: string;
  state: TurnGateState;
  /** 通过 / 没通过的项数（强约束按规则条数，其余门禁一道算一项） */
  passed: number;
  failed: number;
  /** 本补救链里自动打回过几次 */
  attempts?: number;
  /** 一句话结论 */
  summary?: string;
  at: string;
}

export const TURN_GATE_META: Record<TurnGateId, { group: TurnGate["group"]; label: string }> = {
  memory: { group: "dev", label: "强约束" },
  deliverables: { group: "dev", label: "交付物可达" },
  boundary: { group: "dev", label: "越界写入" },
  "design-drift": { group: "design", label: "设计规范" },
  "ui-report": { group: "design", label: "界面打磨交付物" },
  "design-polish": { group: "design", label: "界面检查" },
  "design-mwg": { group: "design", label: "现代网页写法" },
  "design-review": { group: "design", label: "视觉评审" },
  "design-candidate": { group: "design", label: "原型验收" }
};

type GateCarrier = Pick<ProjectedEvent, "completionPending" | "gates" | "gatesSettledAt">;

export type TurnGateInput = { id: TurnGateId; state: TurnGateState; passed?: number; failed?: number; attempts?: number; summary?: string };

/** 由状态推出默认项数：通过 1 / 没通过 1 / 只提醒和没运行不计。 */
export function turnGate(input: TurnGateInput, at: string): TurnGate {
  const meta = TURN_GATE_META[input.id];
  const passed = input.passed ?? (input.state === "passed" ? 1 : 0);
  const failed = input.failed ?? (input.state === "failed" ? 1 : 0);
  return {
    id: input.id, group: meta.group, label: meta.label, state: input.state, passed, failed,
    ...(input.attempts ? { attempts: input.attempts } : {}),
    ...(input.summary ? { summary: input.summary.slice(0, 240) } : {}),
    at
  };
}

/** 把一道门禁的结果并进结束事件（按 id 覆盖），并按「平台核验已结束 + 没有 running」更新 gatesSettledAt。 */
export function withTurnGate<T extends GateCarrier>(end: T, input: TurnGateInput, at: string): T {
  const gate = turnGate(input, at);
  const gates = [...(end.gates ?? []).filter((g) => g.id !== gate.id), gate];
  return settleTurnGates({ ...end, gates }, at);
}

export function turnGatesRunning(gates: readonly TurnGate[] | undefined): boolean {
  return !!gates?.some((g) => g.state === "running");
}

/**
 * 平台核验结束且门禁都跑完：记结束时刻（后跑完的门禁会把它推后）。事件合并不能删字段，所以只写不清；
 * 后台门禁都在平台核验结束前登记 running，展示端按「有 gatesSettledAt 且没有 running」判完成。
 */
export function settleTurnGates<T extends GateCarrier>(end: T, at: string): T {
  if (end.completionPending || turnGatesRunning(end.gates)) return end;
  return { ...end, gatesSettledAt: at };
}
