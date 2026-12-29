import type { DeployRound, SessionBinding, TurnRecord } from "./types.js";
import { isProducerId, producerSpec } from "./message-origin.js";

/**
 * 原生执行号用于审批/追溯；自动补齐只占一个用户可见轮次。
 * 用户轮次（displayTurnNo）：补救链按 continuationOf 归到原轮；其余平台自动消息（额度续聊、部署冲突、自愈、
 * 通知等）按来源归到上一轮，不新增用户轮次（V3.2 §6.1）。旧数据没有 origin，按原规则计数。
 */
export function visibleTurns(turns: readonly TurnRecord[], deployRounds: readonly DeployRound[] = []): TurnRecord[] {
  return presentRounds(turns, deployRounds).turns;
}
/**
 * 显示轮次号：对话轮次与用户手动触发的部署轮按时间一起编号（部署轮登记时间早于某一轮开始，就排在它前面）。
 * 执行轮次号（turnNo）不变；没有开始时间的旧轮次不让部署轮插到它前面。
 */
export function presentRounds(turns: readonly TurnRecord[], deployRounds: readonly DeployRound[] = [], roundOffset = 0): { turns: TurnRecord[]; deployRounds: DeployRound[] } {
  const list = groupTurns(turns);
  const rounds = deployRounds.filter(r => Number.isFinite(Date.parse(r.at))).map(r => ({ ...r })).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let n = roundOffset, i = 0;
  for (const turn of list) {
    const start = Date.parse(turn.startedAt ?? "");
    while (i < rounds.length && Number.isFinite(start) && Date.parse(rounds[i]!.at) < start) rounds[i++]!.displayTurnNo = ++n;
    turn.displayTurnNo = ++n;
  }
  while (i < rounds.length) rounds[i++]!.displayTurnNo = ++n;
  return { turns: list, deployRounds: rounds };
}
function groupTurns(turns: readonly TurnRecord[]): TurnRecord[] {
  const groups = new Map<number, TurnRecord[]>();
  let lastRoot: number | undefined;
  for (const turn of turns) {
    const harnessTurn = turn.continuationOf === undefined && turn.origin !== undefined && isProducerId(turn.origin.producer) && !producerSpec(turn.origin.producer).userTurn;
    const root = turn.continuationOf ?? (harnessTurn && lastRoot !== undefined ? lastRoot : turn.turnNo);
    lastRoot = root;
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
export function visibleBinding(binding: SessionBinding, roundOffset = 0): SessionBinding {
  const { turns, deployRounds } = presentRounds(binding.turns, binding.deployRounds, roundOffset), last = turns.at(-1);
  return { ...binding, turns, ...(deployRounds.length ? { deployRounds } : {}), ...(last?.completionPending && !binding.conflict && !binding.archived ? { status: "running" as const, statusReason: last.statusReason } : {}) };
}
