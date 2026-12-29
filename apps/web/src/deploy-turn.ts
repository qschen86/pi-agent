import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { ProjectedEvent, SessionBinding } from "@pi-agent/runtime-sessions";
import { dirtyChanges, snapshotWorkspace, type WorkspaceRef, type WorkspaceSnapshot } from "../../../packages/runtime-sessions/src/workspace-evidence.js";
import { committedPathsBetween, sessionWorktreeDeployPaths, trustedGitDir, SESSION_CHECKOUT } from "../../../packages/runtime-sessions/src/worktree.js";
import { readStaged } from "../../../scripts/deploy-when-idle.mjs";
import { isFunctionalDeployPath } from "./deploy-code-changes.js";
import type { DeployQueue } from "./deploy-queue.js";
import { createDeployReadCommands } from "./deploy-read-commands.js";

type Project = NonNullable<DeployQueue["project"]>;
type Tree = NonNullable<SessionBinding["worktree"]>;
type Target = { queue: DeployQueue; worktree?: Tree; main?: string };
type Tool = NonNullable<ProjectedEvent["tool"]>;
type Check = (tools: Tool[]) => Promise<Target | undefined>;
const reads = createDeployReadCommands();
const inside = (base: string, path: string) => path === base || path.startsWith(base + sep);
const uncertain = "无法确认本轮改动归属，工作区路径、分支或创建记录不匹配，未自动部署。";
const multiple = "有多个工作区符合本轮改动，无法确认本轮改动归属，未自动部署。";
const ownBranches = (id: string) => [`pi/${id}`, `session/${id}`, id];

/** 只从宿主仓库读取工作区清单，绝不在从工具文本提取的目录里执行 Git。 */
async function inventory({ repo }: Project) {
  const raw = await reads.git(repo, "worktree", "list", "--porcelain", "-z");
  if (!raw) throw new Error("无法读取 CI 项目的工作区登记，未自动部署。");
  return raw.split("\0\0").filter(record => record.startsWith("worktree /")).map(record => {
    const fields = record.split("\0");
    return {
      path: fields[0]!.slice("worktree ".length),
      branch: fields.find(f => f.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length),
      head: fields.find(f => f.startsWith("HEAD "))?.slice(5)
    };
  });
}

type Entry = Awaited<ReturnType<typeof inventory>>[number];

/** 只信主仓库反向登记的管理目录。回执存在但不符合时，不能降级为无回执的旧工作区。 */
export function checkoutBase(admin: string, id: string, path: string, branch: string): string | undefined {
  let receipt: string;
  try { receipt = readFileSync(join(admin, SESSION_CHECKOUT), "utf8"); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  let data;
  try { data = JSON.parse(receipt); } catch { throw new Error("工作区创建回执已损坏，请核对登记。"); }
  if (data?.id !== id || data.path !== path || data.branch !== branch ||
      typeof data.baseCommit !== "string" || !/^[0-9a-f]{40}$/.test(data.baseCommit)) {
    throw new Error("工作区创建回执与会话、路径或分支不符，请核对登记。");
  }
  return data.baseCommit;
}

/** 新工作区核对创建回执，旧工作区回退到 Git 分支日志。两者都必须仍在原分支历史上。 */
async function verifiedTree(project: Project, id: string, entries: Entry[], entry: Entry): Promise<Tree> {
  const { repo, branch: main } = project;
  const { path, branch, head } = entry;
  if (!branch || !head || branch === main || realpathSync(path) !== path ||
      entries.some(other => other.path !== path && other.branch === branch)) throw new Error(uncertain);
  const admin = await trustedGitDir(repo, path);
  let initial = checkoutBase(admin, id, path, branch);
  if (!initial) {
    const history = (await reads.git(repo, "reflog", "show", "--format=%H", `refs/heads/${branch}`))?.split("\n");
    if (history?.[0] !== head) throw new Error(uncertain);
    initial = history.at(-1);
  }
  if (!initial || !await reads.ancestor(repo, initial, head)) throw new Error("工作区 HEAD 已离开创建时的分支历史，未自动部署。");
  return { repoRoot: repo, path, branch, baseRef: main, baseCommit: initial, subdir: "" };
}

/** 只有主线或线上历史能授权提交。预发文件与预发中的临时引用都只提供等待依据。 */
export async function deployBaseline(project: Project, initial: string, main: string | undefined, live?: string) {
  const { repo, root } = project;
  if ((live && await reads.ancestor(repo, initial, live)) ||
      (main && await reads.ancestor(repo, initial, main))) return "ready";
  const staged = readStaged(root)?.sha;
  if ((staged && await reads.ancestor(repo, initial, staged)) ||
      initial === await reads.git(repo, "rev-parse", "--verify", "refs/heads/pi-deploy/staged^{commit}") ||
      (!main && !live)) return "waiting";
  return "unknown";
}

/** 等待期间只读版本，不反复做全仓状态和类型预检。切换后入队前再做完整核对。 */
export async function stillWaitingForBaseline(project: Project, tree: Tree) {
  return await deployBaseline(project, tree.baseCommit, undefined, await reads.live(project.root)) === "waiting";
}

export function checkDeployOwner(bindings: SessionBinding[], id: string, path: string) {
  if (bindings.some(other => other.platformSessionId !== id && !other.archived &&
      (other.worktree?.path === path || other.deployWorktree?.path === path || inside(path, other.workspace)))) {
    throw new Error("这个工作区也在其他会话中使用，无法确认改动归属，未自动部署。");
  }
}

/** 旧版失败时没保存轮末内容，不能补自动提交。只在原会话的部署入口恢复唯一的专属工作区。 */
export async function recoverDeployWorktree(queues: readonly DeployQueue[], s: SessionBinding, events: ProjectedEvent[]) {
  const id = s.platformSessionId;
  if (s.worktree || s.deployWorktree || s.archived || s.mode === "chat" || s.evaluation || s.status !== "idle" ||
      s.sourceMode !== "platform-managed" || !/^rt-[0-9a-f]{16}$/.test(id)) return;
  const turn = s.turns.at(-1);
  if (turn?.status !== "completed" || turn.completionPending) return;
  // 失败后可能已经续聊或自行提交。保留从失败轮到当前轮的归属证据，绝不由此触发补交。
  const failed = s.turns.find(t => t.deployFailure);
  const first = failed ?? turn;
  const tools = turnTools(events, first.continuationOf ?? first.turnNo, turn.turnNo);
  const candidates: Target[] = [];
  for (const queue of queues) {
    if (!queue.project) continue;
    const { repo } = queue.project;
    const path = join(repo, ".pi-worktrees", id);
    const entries = await inventory(queue.project);
    const entry = entries.find(t => t.path === path);
    if (!entry) continue;
    if (!entry.branch || !ownBranches(id).includes(entry.branch)) throw new Error(uncertain);
    // 自动部署未开启时只接回有创建回执的目录。旧版失败允许退回到 Git 登记和分支日志。
    if (!failed && !existsSync(join(await trustedGitDir(repo, path), SESSION_CHECKOUT))) continue;
    if (entries.some(t => t.path !== path && t.path !== repo && (editedIn(tools, s.workspace, t.path) ||
        (t.branch && createdByTurn(tools, s.workspace, repo, t.path, t.branch))))) throw new Error(multiple);
    candidates.push({ queue, worktree: await verifiedTree(queue.project, id, entries, entry) });
  }
  if (candidates.length > 1) throw new Error(multiple);
  return candidates[0];
}

function commands(tools: Tool[]) {
  return tools.filter(t => /^(命令|bash|shell|exec_command|commandExecution|run_command)$/i.test(t.name)
    && (t.exitCode === 0 || (t.exitCode == null && /^(completed|success|succeeded)$/i.test(t.status ?? ""))));
}

/** 必须是该轮成功新建分支和工作区的命令，路径、分支与 Git 登记逐项相符。 */
function createdByTurn(tools: Tool[], workspace: string, repo: string, path: string, branch: string) {
  return commands(tools).some(t => {
    const input = t.input ?? "";
    const add = /(?:^|&&|;|\n)\s*git\s+(?:-C\s+("[^"]+"|'[^']+'|[^\s]+)\s+)?worktree\s+add\s+(?:(?:--quiet|-q)\s+)?-b\s+([^\s]+)\s+("[^"]+"|'[^']+'|[^\s;&]+)/g;
    const clean = (s: string) => s.replace(/^['"]|['"]$/g, "");
    for (const m of input.matchAll(add)) {
      const cwd = m[1] ? resolve(workspace, clean(m[1])) : workspace;
      const arg = clean(m[3]!);
      if (clean(m[2]!) === branch && (resolve(cwd, arg) === path || resolve(repo, arg) === path)) return true;
    }
    return false;
  });
}

function editedIn(tools: Tool[], workspace: string, path: string) {
  return tools.some(t => {
    if (!t.input || /failed|cancelled|denied/i.test(t.status ?? "")) return false;
    if (t.name === "文件修改") return t.input.split("\n").some(f => isFunctionalDeployPath(f) && inside(path, resolve(workspace, f)));
    if (/^(edit|write|multiedit|write_file|edit_file)$/i.test(t.name)) {
      try {
        const input = JSON.parse(t.input);
        const file = input?.file_path ?? input?.path ?? input?.filePath;
        return typeof file === "string" && isFunctionalDeployPath(file) && inside(path, resolve(workspace, file));
      } catch { return false; }
    }
    return false;
  });
}

async function changedCode(before: WorkspaceSnapshot | undefined, ref: WorkspaceRef) {
  const after = await snapshotWorkspace(ref);
  if (!before || !after) throw new Error("无法核对本轮工作区改动，未自动部署。");
  if (dirtyChanges(before, after).some(isFunctionalDeployPath)) return true;
  if (before.head === after.head) return false;
  return (await committedPathsBetween(ref.workspace, ref.worktree, before.head, after.head)).some(isFunctionalDeployPath);
}

async function observe(queue: DeployQueue, s: SessionBinding): Promise<Check> {
  const project = queue.project!;
  const { repo, branch } = project;
  const bound = s.worktree ?? s.deployWorktree;
  if (bound) {
    if (bound.repoRoot !== repo || bound.removedAt) return async () => undefined;
    const ref = { workspace: bound.path, worktree: bound };
    const baseline = await snapshotWorkspace(ref);
    return async () => {
      if (await changedCode(baseline, ref)) return { queue };
    };
  }

  const before = await inventory(project);
  // 只有会话专属路径和分支同时匹配，才为未绑定的旧工作区取轮前快照。
  const ownPath = join(repo, ".pi-worktrees", s.platformSessionId);
  const branches = ownBranches(s.platformSessionId);
  const prior = before.find(t => t.path === ownPath && t.branch && branches.includes(t.branch));
  const priorRef = prior && { workspace: ownPath, worktree: { repoRoot: repo, path: ownPath } };
  const oldPaths = new Set(before.map(t => t.path));
  const oldBranches = new Set(before.map(t => t.branch));
  const current = before.filter(t => inside(t.path, s.workspace)).sort((a,b) => b.path.length - a.path.length)[0];
  const ref = current && { workspace: current.path, ...(current.path === repo ? {} : { worktree: { repoRoot: repo, path: current.path } }) };
  const mainRef = `refs/heads/${branch}`;
  const [base, live, snapshot, priorSnapshot] = await Promise.all([
    reads.git(repo, "rev-parse", "--verify", mainRef), reads.live(project.root),
    ref ? snapshotWorkspace(ref) : undefined,
    priorRef ? snapshotWorkspace(priorRef) : undefined
  ]);
  return async tools => {
    const after = await inventory(project);
    const candidates: Tree[] = [];
    for (const tree of after) {
      const { path, head } = tree;
      if (path === repo) continue;
      const ownName = path === ownPath;
      const reuse = ownName && !!prior && !!priorRef;
      if (reuse) {
        if (tree.branch !== prior.branch || realpathSync(path) !== path || prior.head !== priorSnapshot?.head) throw new Error(uncertain);
        if (!await changedCode(priorSnapshot, priorRef)) continue;
      }
      const edited = editedIn(tools, s.workspace, path);
      if (!reuse && oldPaths.has(path) && !edited) continue;
      const created = tree.branch && createdByTurn(tools, s.workspace, repo, path, tree.branch);
      if (!created && !edited && !ownName) {
        // 无法可靠解析的创建命令只能用于告警，不能成为提交授权。
        if (!commands(tools).some(t => /\bworktree\s+add\b/.test(t.input ?? "") && t.input?.includes(path))) continue;
      }
      if (/rt-[0-9a-f]{16}/.test((path + "/" + tree.branch).replaceAll(s.platformSessionId, ""))) {
        throw new Error("无法确认本轮改动归属，工作区路径或分支属于其他会话，未自动部署。");
      }
      if (!head || !base || !tree.branch || (!reuse && (oldPaths.has(path) || oldBranches.has(tree.branch))) ||
          (!inside(s.workspace, path) && !inside(repo, path)) ||
          (ownName ? !branches.includes(tree.branch) : !created)) throw new Error(uncertain);
      const verified = await verifiedTree(project, s.platformSessionId, after, tree);
      // 工具命令匹配的自定义目录仍限于轮初主线或线上提交，预发等待只对专属目录开放。
      if (!ownName && verified.baseCommit !== base && verified.baseCommit !== live) throw new Error(uncertain);
      if (reuse && (!prior.head || !await reads.ancestor(repo, prior.head, head))) throw new Error(uncertain);
      const paths = await sessionWorktreeDeployPaths(repo, path, branch, verified.baseCommit);
      if (paths.some(isFunctionalDeployPath)) candidates.push(verified);
    }
    if (candidates.length > 1) throw new Error(multiple);
    if (candidates[0]) return { queue, worktree: candidates[0] };

    // 共享检出只能发布能核对到本轮 git commit 回执的主线提交，绝不替它 add -A。
    if (ref) {
      if (!await changedCode(snapshot, ref)) return;
    } else if (!editedIn(tools, s.workspace, repo) && !commands(tools).some(t => t.input?.includes(repo) && /\bgit\b.*\bcommit\b/.test(t.input))) return;
    const main = after.find(t => t.branch === branch)?.head;
    const receipt = commands(tools).some(t => {
      const m = /^\[([^\s]+) ([a-f0-9]{7,40})\]/m.exec(t.output ?? "");
      return /\bgit\b[^\n]*\bcommit\b/.test(t.input ?? "") && m?.[1] === branch && main?.startsWith(m[2]!);
    });
    if (main && base && main !== base && receipt && await reads.git(repo, "rev-parse", `${main}^`) === base) {
      const diff = await reads.git(repo, "diff", "--name-only", "-z", base, main, "--");
      if (diff?.split("\0").some(isFunctionalDeployPath)) return { queue, main };
      if (diff !== undefined) return;
    }
    throw new Error("共享目录的改动无法安全归到本会话，未自动部署。请使用独立工作区或核对后手动部署。");
  };
}

function turnTools(events: ProjectedEvent[], first: number, last: number) {
  return events.flatMap(e => e.turnNo !== undefined && e.turnNo >= first && e.turnNo <= last &&
    e.kind === "tool" && !e.partial && !e.subagent && e.tool ? [e.tool] : []);
}

/** 只检查宿主实际接入的项目。多个工作区有冲突时不能用先后顺序猜归属。 */
export async function observeDeployTurn(queues: readonly DeployQueue[], s: SessionBinding, first: number) {
  const checks = await Promise.all(queues.filter(q => q.project).map(q => observe(q, s)));
  return async (events: ProjectedEvent[], last: number) => {
    const tools = turnTools(events, first, last);
    const targets = (await Promise.all(checks.map(check => check(tools)))).filter(Boolean);
    if (targets.length > 1) throw new Error(multiple);
    return targets[0];
  };
}
