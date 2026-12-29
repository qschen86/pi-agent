import type { Room, RoomBoardItem, RoomBoardKind, RoomMember } from "./room-types.js";

/** 共识板：成员在回复末尾提议「已定 / 待定 / 负责」，人确认后才生效；人也可以直接添加。 */
export const BOARD_KINDS: RoomBoardKind[] = ["decided", "open", "owner"];
export const BOARD_LABEL: Record<RoomBoardKind, string> = { decided: "已定", open: "待定", owner: "负责" };
const LABEL_KIND: Record<string, RoomBoardKind> = { 已定: "decided", 待定: "open", 负责: "owner" };
export const BOARD_TEXT_MAX = 300;
/** 单条回复最多解析出的提议数 */
export const BOARD_PROPOSALS_PER_REPLY = 10;
/** 一个讨论室共识板的条目上限（含已忽略）：超出后不再接收新提议和新条目 */
export const BOARD_MAX_ITEMS = 300;
/** 投递里每类最多带几条 */
export const BOARD_PROMPT_PER_KIND = 10;
const BOARD_PROMPT_ITEM_MAX = 200;

/** ownerAlias：负责人别名；null = 人（写成「负责：人类 …」或「负责：你 …」） */
export interface BoardProposal { kind: RoomBoardKind; text: string; ownerAlias?: string | null }

const MARKER = /^\s*(?:#{1,6}\s*)?(?:【共识】|共识(?:板)?\s*[:：]?)\s*$/;
const FENCE_OPEN = /^\s*```\s*共识\s*$/;
const ITEM = /^\s*(?:[-*•]|\d+[.)、])?\s*(已定|待定|负责)\s*[:：]\s*(.+?)\s*$/;

/**
 * 解析成员回复末尾的「共识」块：取最后一个【共识】标记（或 ```共识 代码块）之后连续的
 * 「- 已定：… / - 待定：… / - 负责：@别名 …」行；遇到其它非空行就停。负责项的 @别名 只认在场成员。
 */
export function parseBoardProposals(text: string, members: Pick<RoomMember, "alias" | "removedAt">[]): BoardProposal[] {
  const lines = String(text ?? "").split(/\r?\n/);
  let start = -1, fenced = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (MARKER.test(lines[i]!)) { start = i + 1; fenced = false; break; }
    if (FENCE_OPEN.test(lines[i]!)) { start = i + 1; fenced = true; break; }
  }
  if (start < 0) return [];
  const aliases = members.filter((m) => !m.removedAt).map((m) => m.alias).sort((a, b) => b.length - a.length);
  const out: BoardProposal[] = [];
  for (let i = start; i < lines.length && out.length < BOARD_PROPOSALS_PER_REPLY; i++) {
    const line = lines[i]!;
    if (fenced && /^\s*```\s*$/.test(line)) break;
    if (!line.trim()) continue;
    const m = ITEM.exec(line);
    if (!m) break;
    const kind = LABEL_KIND[m[1]!]!;
    let body = m[2]!.replace(/[*_`]+/g, "").trim();
    let ownerAlias: string | null | undefined;
    if (kind === "owner") {
      const hit = aliases.find((a) => body.startsWith(`@${a}`) && !/\w/.test(body.charAt(a.length + 1)));
      if (hit) { ownerAlias = hit; body = body.slice(hit.length + 1).replace(/^[\s:：,，、]+/, ""); }
      else if (/^(?:人类|你)[\s:：,，、]/.test(body)) { ownerAlias = null; body = body.replace(/^(?:人类|你)[\s:：,，、]+/, ""); }
    }
    if (!body) continue;
    out.push({ kind, text: body.slice(0, BOARD_TEXT_MAX), ...(ownerAlias !== undefined ? { ownerAlias } : {}) });
  }
  return out;
}

const ownerLabel = (room: Pick<Room, "members">, item: RoomBoardItem) => {
  if (item.kind !== "owner") return "";
  const m = item.ownerMemberId ? room.members.find((x) => x.memberId === item.ownerMemberId) : undefined;
  return m ? `@${m.alias} ` : item.ownerMemberId === null ? "人 " : "";
};
/** 成员看到的来源：成员写 @别名，人加的 / 人选出的写「人」（不暴露登录账号名） */
const origin = (item: RoomBoardItem) => `${item.source.seq ? `#${item.source.seq} ` : ""}${item.source.memberId ? item.source.by : "人"}`;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 投递给成员的「共识板」段：只带已确认条目；负责项只列这个成员的；每类有上限，超出请成员查文件 */
export function renderBoardForDelivery(room: Room, member: RoomMember): string {
  const items = (room.board ?? []).filter((x) => x.state === "confirmed");
  const decided = items.filter((x) => x.kind === "decided");
  const open = items.filter((x) => x.kind === "open");
  const mine = items.filter((x) => x.kind === "owner" && x.ownerMemberId === member.memberId && !x.done);
  const list = (xs: RoomBoardItem[]) => {
    const shown = xs.slice(-BOARD_PROMPT_PER_KIND).map((x) => `- ${clip(x.text, BOARD_PROMPT_ITEM_MAX)}（${origin(x)}）`);
    return xs.length > shown.length ? [`- …另有 ${xs.length - shown.length} 条较早的，见 board.md`, ...shown] : shown;
  };
  const body = items.length
    ? [decided.length ? `已定：\n${list(decided).join("\n")}` : "", open.length ? `待定：\n${list(open).join("\n")}` : "", mine.length ? `你负责：\n${list(mine).join("\n")}` : ""].filter(Boolean).join("\n")
    : "暂无";
  return `## 共识板（人已确认，仅供参考；全文见 .pi-room/${room.roomId}/board.md）\n${body}\n\n如果这次回复形成了新的结论、待定问题或分工，在回复最后单独写一段（没有就不写；由人确认后才进入共识板）：\n【共识】\n- 已定：…\n- 待定：…\n- 负责：@别名 …`;
}

/** 快照里的 board.md：已确认按类列出，待确认单列；hiddenSeqs 是独立作答中还不能放出的回复 */
export function renderBoardSnapshot(room: Room, hiddenSeqs: Set<number>): string {
  const items = (room.board ?? []).filter((x) => x.state !== "dismissed" && !(x.source.seq && hiddenSeqs.has(x.source.seq)));
  const line = (x: RoomBoardItem) => `- ${x.kind === "owner" ? ownerLabel(room, x) : ""}${x.text}（${origin(x)}${x.done ? " · 已完成" : ""}）`;
  const confirmed = BOARD_KINDS.map((k) => {
    const xs = items.filter((x) => x.state === "confirmed" && x.kind === k);
    return `## ${BOARD_LABEL[k]}\n${xs.map(line).join("\n") || "无"}`;
  }).join("\n\n");
  const pending = items.filter((x) => x.state === "proposed");
  return `# 共识板 · ${room.title}\n群聊 ${room.roomId}；只有「已确认」的条目代表人的决定，「待确认」是成员提议，可能有错。\n\n${confirmed}\n\n## 待确认\n${pending.map((x) => `- ${BOARD_LABEL[x.kind]}：${x.kind === "owner" ? ownerLabel(room, x) : ""}${x.text}（${origin(x)}）`).join("\n") || "无"}\n`;
}
