import type { SessionBinding, TurnRecord } from "./types.js";

/** 原生执行号用于审批/追溯；自动补齐只占一个用户可见轮次。 */
export function visibleTurns(turns: readonly TurnRecord[]): TurnRecord[] {
  const groups = new Map<number, TurnRecord[]>();
  for (const turn of turns) {
    const root = turn.continuationOf ?? turn.turnNo;
    const group = groups.get(root) ?? [];
    group.push(turn); groups.set(root, group);
  }
  return [...groups.values()].map((group, index) => {
    const first = group[0]!, last = group.at(-1)!;
    const turn = { ...last, displayTurnNo: index + 1, executionTurnNos: group.map(t => t.turnNo), startedAt: first.startedAt, promptPreview: first.promptPreview };
    if (last.completionPending) { turn.status = "running"; turn.statusReason = "正在检查并补齐本轮交付"; delete turn.endedAt; }
    return turn;
  });
}
export function visibleBinding(binding: SessionBinding): SessionBinding {
  const turns = visibleTurns(binding.turns), last = turns.at(-1);
  return { ...binding, turns, ...(last?.completionPending && !binding.conflict && !binding.archived ? { status: "running" as const, statusReason: last.statusReason } : {}) };
}
