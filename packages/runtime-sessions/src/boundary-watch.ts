/**
 * 越界写入的回合结束检查（Development Harness P1c 第 1 步：只发现不拦）。
 *
 * worktree 会话应该只改自己的 worktree。回合开始、结束各给同一仓库的「主检出目录 + 其他已登记会话的 worktree」拍一次快照
 * （已跟踪文件的未提交状态：路径 → 修改时间:大小，加 HEAD），两次之间变了的文件就是「回合期间有人改了别处」。
 * 不是会话登记的 git worktree（如线上数据目录 position-guard-refresh）和归档清理中的 worktree 不盯，免得外部服务写入或删目录被算成越界。
 *
 * 归属：快照只能说明「这段时间里变了」，说不清是谁改的。所以：
 * - 那棵树的主人（拥有该 worktree 的会话；主检出目录则是直接在主目录里跑、没开 worktree 的会话）回合期间也在跑 → 当成主人自己改的，跳过；
 * - 其余变化归到本会话；回合期间没有别的会话在跑 → solo（基本可以认定），有 → shared。
 * 人直接在主目录里改文件也会被记成 solo，这是已知的限制。只记录（审计 + 时间线通知），不给模型续发提醒。
 */
import { realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { listRepoWorktrees, trackedDirtyState } from "./worktree.js";

export interface TreeState { path: string; main: boolean; head: string; /** 已跟踪且未提交的文件（相对该树根）→ 修改时间:大小 */ files: Map<string, string> }
export interface BoundarySnapshot { at: number; repoRoot: string; own: string; trees: TreeState[] }
export interface BoundaryChange { path: string; main: boolean; files: string[]; /** 回合开始前就有未提交改动的文件 */ preDirty: string[] }
export interface BoundarySession { platformSessionId: string; workspace: string; worktreePath?: string; turns: ReadonlyArray<{ startedAt?: string; endedAt?: string; status: string }> }
export interface BoundaryAttribution { changes: BoundaryChange[]; confidence: "solo" | "shared"; /** 回合期间同仓库里也在跑的其他会话 */ concurrent: string[] }

const MAX_TREES = 60;
const MAX_FILES = 2000;
const SNAPSHOT_TIMEOUT_MS = 8000;

const real = (p: string): string => { try { return realpathSync(p); } catch { return p; } };
const signatureOf = (file: string): string => { try { const s = statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return "gone"; } };
const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

async function takeSnapshot(repoRoot: string, own: string, registered?: readonly string[]): Promise<BoundarySnapshot | undefined> {
  const trees = await listRepoWorktrees(repoRoot);
  if (!trees.length) return undefined;
  const rootReal = real(repoRoot), ownReal = real(own);
  // 给了登记列表就只盯主检出目录 + 登记中的会话 worktree：线上数据目录等恰好是 git worktree 的目录不归任何会话，变了不算越界
  const allowed = registered ? new Set(registered.map(real)) : undefined;
  const watched = trees.filter((t) => allowed ? real(t) === rootReal || allowed.has(real(t)) : true);
  const others = watched.filter((t) => real(t) !== ownReal).slice(0, MAX_TREES);
  const states = await Promise.all(others.map(async (path): Promise<TreeState | undefined> => {
    const main = real(path) === rootReal;
    const st = await trackedDirtyState(repoRoot, path, main);
    if (!st) return undefined;
    const files = new Map<string, string>();
    for (const p of st.dirty.slice(0, MAX_FILES)) files.set(p, signatureOf(join(path, p)));
    return { path, main, head: st.head, files };
  }));
  return { at: Date.now(), repoRoot, own, trees: states.filter((s): s is TreeState => !!s) };
}

/** 拍快照；registered 给出时只盯主检出目录和这些已登记的会话 worktree。超时或失败返回 undefined（只是不取证，不影响会话）。 */
export async function snapshotBoundary(repoRoot: string, own: string, registered?: readonly string[]): Promise<BoundarySnapshot | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([takeSnapshot(repoRoot, own, registered), new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), SNAPSHOT_TIMEOUT_MS); timer.unref(); })]);
  } catch { return undefined; } finally { if (timer) clearTimeout(timer); }
}

/**
 * 两次快照之间各棵树的变化：新出现或修改时间 / 大小变了的未提交文件；HEAD 没变时，原本有改动、后来变干净的也算（被还原了）。
 * HEAD 变了（提交、快进）时不把「变干净」算进来，那多半是提交带走的。只比较两次都拍到的树。
 */
export function boundaryChanges(before: BoundarySnapshot, after: BoundarySnapshot): BoundaryChange[] {
  const prev = new Map(before.trees.map((t) => [real(t.path), t]));
  const out: BoundaryChange[] = [];
  for (const t of after.trees) {
    const b = prev.get(real(t.path));
    if (!b) continue;
    const files = [...t.files].filter(([p, sig]) => b.files.get(p) !== sig).map(([p]) => p);
    if (b.head === t.head) for (const p of b.files.keys()) if (!t.files.has(p)) files.push(p);
    if (files.length) out.push({ path: t.path, main: t.main, files, preDirty: files.filter((p) => b.files.has(p)) });
  }
  return out;
}

const overlaps = (s: BoundarySession, start: number, end: number): boolean => s.turns.some((t) => {
  const a = Date.parse(t.startedAt ?? "");
  if (!Number.isFinite(a) || a > end) return false;
  const z = t.endedAt ? Date.parse(t.endedAt) : t.status === "running" || t.status === "waiting-input" || t.status === "queued" ? end : NaN;
  return Number.isFinite(z) && z >= start;
});

/** 把变化归属到本会话：去掉树主人回合期间也在跑的那些，判断有没有别的会话同时在跑。 */
export function attributeBoundary(changes: BoundaryChange[], o: { pid: string; repoRoot: string; start: number; end: number; sessions: ReadonlyArray<BoundarySession> }): BoundaryAttribution {
  const rootReal = real(o.repoRoot);
  const sameRepo = o.sessions.filter((s) => s.platformSessionId !== o.pid && (s.worktreePath ? inside(real(s.worktreePath), rootReal) : inside(real(s.workspace), rootReal)));
  const running = sameRepo.filter((s) => overlaps(s, o.start, o.end));
  const kept = changes.filter((c) => {
    const tree = real(c.path);
    const owners = c.main ? running.filter((s) => !s.worktreePath) : running.filter((s) => s.worktreePath && real(s.worktreePath) === tree);
    return owners.length === 0;
  });
  return { changes: kept, confidence: running.length ? "shared" : "solo", concurrent: running.map((s) => s.platformSessionId) };
}

const treeLabel = (c: BoundaryChange): string => c.main ? `主检出目录 ${c.path}` : `worktree ${c.path}`;

/** 时间线通知：哪棵树、哪些文件、能不能确定是本会话。 */
export function boundaryNotice(a: BoundaryAttribution): string {
  const total = a.changes.reduce((n, c) => n + c.files.length, 0);
  const where = a.changes.slice(0, 3).map((c) => `${treeLabel(c)}（${c.files.slice(0, 3).join("、")}${c.files.length > 3 ? ` 等 ${c.files.length} 个` : ""}）`).join("；");
  const who = a.confidence === "solo" ? "这段时间没有别的会话在跑" : `同时还有 ${a.concurrent.length} 个会话在跑，不一定是本会话改的`;
  return `本轮期间，自己 worktree 以外有 ${total} 个已跟踪文件变了：${where}${a.changes.length > 3 ? " 等" : ""}。${who}；只记录，不拦截`;
}
