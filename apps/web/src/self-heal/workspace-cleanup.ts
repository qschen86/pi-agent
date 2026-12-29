import { DRAFT_DIR, preserveSessionDrafts, slimSessionWorktree } from "../../../../packages/runtime-sessions/src/worktree.js";
import { lstat, readdir, readFile, realpath, rm, rmdir } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { DiskSkippedItem, DiskUsageEntry, HostGuardOptions } from "./host-guard.js";

export const MANUAL_WORKTREE_GRACE = 3_600_000;
const SESSION = /^rt-[a-f0-9]{16}$/;
const DAY = 86_400_000;
const SHA = /^[a-f0-9]{40}$/;
const KEY = /^[a-f0-9]{64}$/;

type Reason = "bound" | "changes" | "recent" | "other";
class Retain extends Error {
  constructor(readonly reason: Reason, message: string) { super(message); }
}

export interface WorkspaceItem {
  kind: "worktree" | "template" | "reverse";
  path: string;
  name: string;
  lastUsedAt: string;
  fingerprint: string;
  bytes: number;
  drafts?: boolean;
}

async function entries(path: string) {
  try { return await readdir(path, { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function regular(path: string) {
  const st = await lstat(path);
  if (!st.isFile() || st.size > 65536 || await realpath(path) !== path) throw new Error("标记文件异常");
  return (await readFile(path, "utf8")).trim();
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + "/");
const tier = (kind: WorkspaceItem["kind"]) => kind === "worktree" ? "worktrees" : kind === "template" ? "caches" : "temp";

/** 枚举和执行共用一套判断。只处理有平台来源证明的目录，不从占用排行反推目标。 */
export class WorkspaceCleanup {
  constructor(
    private readonly opts: HostGuardOptions,
    private readonly gui: string,
    private readonly tmp: string,
    private readonly now: () => Date,
    private readonly exec: NonNullable<HostGuardOptions["execAsync"]>,
    private readonly size: (path: string) => Promise<number>,
  ) {}

  private async git(...args: string[]) {
    const result = await this.exec("git", ["--no-optional-locks", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
      "-C", this.opts.repoRoot!, ...args], { timeoutMs: 15_000 });
    if (!result.ok) throw new Error("Git 检查或移除失败");
    return result.stdout.trimEnd();
  }

  private async protected(path: string, worktree: boolean, idleOwner?: string) {
    const canonical = async (p: string) => {
      let dir = resolve(p);
      for (;;) {
        try { return resolve(await realpath(dir), relative(dir, resolve(p))); }
        catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT" || dirname(dir) === dir) throw err;
          dir = dirname(dir);
        }
      }
    };
    // 会话可把整个 Documents 或主仓库作为工作目录；只在托管副本边界内收窄保护范围。
    const paths = [process.cwd(), ...(this.opts.protectedWorkspaces?.(idleOwner) ?? [])];
    for (const p of new Set(paths)) {
      const dir = await canonical(p);
      if (inside(resolve(p), path) || inside(dir, path) || (worktree ? dir === dirname(path) : inside(path, dir))) return true;
    }
    return false;
  }

  private async pending(path: string, sha: string) {
    for (const [sub, verify] of [["when-idle/requests", false], ["verify/jobs", true]] as const) {
      const dir = join(this.gui, sub);
      for (const entry of await entries(dir)) {
        if (!entry.name.endsWith(".json")) continue;
        const job = JSON.parse(await readFile(join(dir, entry.name), "utf8"));
        if (verify && ["succeeded", "failed", "cancelled"].includes(job.state)) continue;
        if (job.sha === sha || job.notifySession === basename(path) || job.requester?.sessionId === basename(path)
          || (job.workspace && inside(await realpath(job.workspace).catch(() => resolve(job.workspace)), path))) return true;
      }
    }
    return false;
  }

  private async checkTree(path: string, age: number, grace: number, slim = false) {
    const name = basename(path);
    const session = this.opts.worktreeSessionState?.(name);
    if ((slim ? !this.opts.idleWorktree?.(name) : session === "active") || await this.protected(path, true, slim ? name : undefined)) throw new Retain("bound", "仍绑定活跃或未归档会话");
    if (session !== "archived" && age < grace) throw new Retain("recent", "仍在工作副本宽限期内");
    const repo = await realpath(this.opts.repoRoot!);
    if (dirname(path) !== join(repo, ".pi-worktrees")) throw new Error("工作副本路径异常");
    // 同时校验主仓库登记、回指和锁，不让副本内的 .git 把命令引到另一个仓库。
    const files = await readdir(path);
    if (!slim && session && !files.length) return { head: "empty", drafts: false };
    const drafts = files.includes(DRAFT_DIR);
    if (!slim && drafts && (session !== "archived" || !SESSION.test(name)
      || !(await lstat(join(path, DRAFT_DIR))).isDirectory())) throw new Retain("changes", "保留本地设计稿");
    if (!files.includes(".git")) throw new Retain("changes", "未登记的本地文件或产物");
    const pointer = await regular(join(path, ".git"));
    const admin = pointer.slice("gitdir: ".length);
    if (!pointer.startsWith("gitdir: ") || dirname(admin) !== join(repo, ".git/worktrees")
      || await regular(join(admin, "gitdir")) !== join(path, ".git")) throw new Error("无法核实 Git 登记");
    if ((await readdir(admin)).some(f => /^(locked|.*\.lock|.*_HEAD|rebase-.*|sequencer)$/.test(f) && f !== "ORIG_HEAD" && f !== "FETCH_HEAD")) {
      throw new Error("工作副本已锁定或正在变更");
    }
    const wt = (...args: string[]) => this.git("--git-dir", admin, "--work-tree", path, ...args);
    if (slim && (await entries(join(admin, "info"))).some(entry => entry.name === "sparse-checkout")) throw new Error("已精简");
    const head = await wt("rev-parse", "--verify", "HEAD");
    if (!SHA.test(head)) throw new Error("HEAD 异常");
    const merged = (ref: string) => this.git("merge-base", "--is-ancestor", head, ref).then(() => true, () => false);
    if (slim || drafts || !await merged("refs/heads/main")) {
      const live = this.opts.deployedSha;
      if (!live || !SHA.test(live) || await regular(join(await realpath(join(this.gui, "current")), ".deploy-ok")) !== live
        || !await merged(live)) throw new Retain("changes", "存在尚未合并或未上线的提交");
    }
    // 老会话有三种精确命名，不能靠分支后缀猜归属。
    if ((slim || drafts || SESSION.test(name)) && !["pi/", "session/", ""].map(prefix => "refs/heads/" + prefix + name).includes(await wt("symbolic-ref", "HEAD"))) throw new Error("会话分支不匹配");
    if (drafts && !slim && await wt("ls-files", "-z", "--", DRAFT_DIR)) throw new Error("设计稿中包含受控文件");
    const status = await wt("status", "--porcelain=v1", "--untracked-files=normal", "--ignored=matching", "-z");
    for (const entry of status.split("\0").filter(Boolean)) {
      if (!entry.startsWith("!! ")) throw new Retain("changes", "存在未提交改动");
      if (slim || (drafts && entry === "!! " + DRAFT_DIR + "/")) continue;
      if (!/^!! (?:node_modules\/|(?:apps|packages|experiments)\/[\w.-]+\/node_modules\/|\.pi-deps-ready\.json|\.pi-deps\.mutex)$/.test(entry)) {
        throw new Retain("changes", "含本地文件或交付产物");
      }
    }
    if ((await wt("ls-files", "-v", "-z")).split("\0").some(s => s && !(slim ? /^H / : /^[HS] /).test(s))) throw new Error("索引标记异常");
    if (await this.pending(path, head)) throw new Error("等待部署或验证");
    return { head, drafts };
  }

  private async templateKeys(root: string) {
    const keep = new Set<string>();
    const dirs = (await entries(root)).filter(d => d.isDirectory() && KEY.test(d.name));
    const dated = await Promise.all(dirs.map(async d => ({ key: d.name, at: (await lstat(join(root, d.name))).mtimeMs })));
    for (const d of dated.sort((a, b) => b.at - a.at).slice(0, 3)) keep.add(d.key);
    for (const dir of [this.opts.repoRoot, join(this.gui, "slots/blue"), join(this.gui, "slots/green")]) {
      if (!dir) continue;
      try { keep.add(JSON.parse(await regular(join(await realpath(dir), ".pi-deps-ready.json"))).key); }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
    }
    return dated.map(d => d.key).filter(key => !keep.has(key));
  }

  private async inspect(kind: WorkspaceItem["kind"], path: string, grace: number, slim = false) {
    const st = await lstat(path);
    if (!st.isDirectory() || await realpath(path) !== path || (process.getuid && st.uid !== process.getuid())) throw new Error("目录身份异常");
    const now = this.now().getTime(), age = now - st.mtimeMs;
    let identity = "", drafts = false;
    if (kind === "worktree") {
      ({ head: identity, drafts } = await this.checkTree(path, age, grace, slim));
    } else {
      if (await this.protected(path, false)) throw new Error("正在使用");
      if (kind === "template") {
        const key = basename(path);
        if (age < 7 * DAY || !KEY.test(key) || !(await this.templateKeys(dirname(path))).includes(key)
          || (await readdir(path)).sort().join(",") !== "payload,template.json") return null;
        const lock = join(path, "payload/node_modules/.package-lock.json");
        const stats = await lstat(lock);
        if (!stats.isFile() || await realpath(lock) !== lock || now - Math.max(stats.mtimeMs, stats.atimeMs) < 7 * DAY) return null;
        identity = await regular(join(path, "template.json"));
        const receipt = JSON.parse(identity);
        if (receipt.version !== 1 || receipt.key !== key || !KEY.test(receipt.installedLock)) return null;
      } else {
        if (age < DAY || !/^rv-[a-zA-Z0-9]{6}$/.test(basename(path)) || !this.opts.repoRoot
          || (await readdir(path)).sort().join(",") !== ".pi-reverse,b,h") return null;
        identity = await regular(join(path, ".pi-reverse"));
        if (identity !== "disposable-v1") return null;
        const objects = join(await realpath(this.opts.repoRoot), ".git/objects");
        for (const side of ["b", "h"]) {
          if (await regular(join(path, side, ".git/objects/info/alternates")) !== objects) return null;
        }
      }
    }
    const idle = await this.exec("/usr/sbin/lsof", ["-nP", "+D", path], { timeoutMs: 8000 });
    if (idle.ok || idle.stdout.trim() || idle.stderr.trim()) throw new Error("正在使用或无法确认闲置");
    const check = await lstat(path);
    if (check.dev !== st.dev || check.ino !== st.ino || check.ctimeMs !== st.ctimeMs || await realpath(path) !== path) return null;
    return { kind, path, name: kind === "template" ? basename(path).slice(0, 10) : basename(path),
      head: identity, drafts, fingerprint: JSON.stringify([st.dev, st.ino, st.ctimeMs, identity, drafts]), lastUsedAt: new Date(st.mtimeMs).toISOString() };
  }

  private async measureItem(item: Omit<WorkspaceItem, "bytes">) {
    const bytes = await this.size(item.path);
    const kept = item.drafts ? await this.size(join(item.path, DRAFT_DIR)) : 0;
    if (kept < 0 || bytes < kept || !Number.isFinite(bytes - kept)) throw new Error("统计未完成");
    return { ...item, bytes: bytes - kept };
  }

  async reclaimArchived(name: string) {
    if (!this.opts.repoRoot || !SESSION.test(name) || this.opts.worktreeSessionState?.(name) !== "archived") return false;
    const path = join(await realpath(this.opts.repoRoot), ".pi-worktrees", name);
    if (!(await entries(path)).some(entry => entry.name === ".git" && entry.isFile())) return false;
    const item = await this.inspect("worktree", path, DAY);
    if (!item || this.opts.worktreeSessionState(name) !== "archived") return false;
    return this.remove(await this.measureItem(item), DAY);
  }

  /** 只剔除可从 Git 恢复的历史资源。保留本地交付物、分支、依赖与整个工作目录。 */
  async slimIdle() {
    const changed: string[] = [];
    if (!this.opts.repoRoot || !this.opts.idleWorktree) return changed;
    const repo = await realpath(this.opts.repoRoot);
    const root = join(repo, ".pi-worktrees");
    for (const entry of await entries(root)) {
      const name = entry.name;
      if (!entry.isDirectory() || !SESSION.test(name)) continue;
      const path = join(root, name);
      try {
        const idle = () => this.opts.idleWorktree?.(name) === true;
        if (!idle()) continue;
        const item = await this.inspect("worktree", path, MANUAL_WORKTREE_GRACE, true);
        if (!item || !idle() || await this.protected(path, true, name)) continue;
        if (await slimSessionWorktree(repo, path, item.head, idle)) changed.push(name);
      } catch { /* 闲置、上线或 Git 状态无法确认时不改动，留待下次巡检。 */ }
    }
    return changed;
  }

  // 目录统计只读，包含受保护项。任一路径超时均不把不完整的结果写进趋势。
  async usage(): Promise<DiskUsageEntry[]> {
    const rows: DiskUsageEntry[] = [];
    const measure = async (label: string, dir: string, pattern?: RegExp) => {
      try {
        if (!(await lstat(dir)).isDirectory()) return;
        const paths = (await entries(dir)).filter(d => d.isDirectory() && (!pattern || pattern.test(d.name))).map(d => join(dir, d.name));
        let bytes = 0;
        for (const path of pattern ? paths : [dir]) {
          const size = await this.size(path);
          if (!Number.isFinite(size) || size < 0) throw new Error("占用统计不完整");
          bytes += size;
        }
        rows.push({ label, count: paths.length, bytes });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") rows.push({ label, bytes: 0, incomplete: true });
      }
    };
    if (this.opts.repoRoot) {
      await measure("会话副本目录", join(this.opts.repoRoot, ".pi-worktrees"));
      await measure("反向验证目录", this.tmp, /^rv-[a-zA-Z0-9]{6}$/);
    }
    if (this.opts.homeDir) await measure("依赖模板", join(this.opts.homeDir, ".cache/pi-agent/dependency-templates"), KEY);
    return rows;
  }

  async *candidates(grace: number, skipped: DiskSkippedItem[], retained?: Partial<Record<Reason, number>>): AsyncGenerator<WorkspaceItem> {
    const roots: [WorkspaceItem["kind"], string, RegExp][] = [];
    if (this.opts.repoRoot) {
      roots.push(["worktree", join(this.opts.repoRoot, ".pi-worktrees"), /^(?!verify-)[\w][\w.-]*$/]);
      roots.push(["reverse", this.tmp, /^rv-[a-zA-Z0-9]{6}$/]);
    }
    if (this.opts.homeDir) roots.push(["template", join(this.opts.homeDir, ".cache/pi-agent/dependency-templates"), KEY]);
    for (const [kind, root, pattern] of roots) {
      try {
        if (!(await lstat(root)).isDirectory()) continue;
        const dir = await realpath(root);
        if (kind !== "reverse" && dir !== join(await realpath(kind === "template" ? this.opts.homeDir! : this.opts.repoRoot!),
          kind === "template" ? ".cache/pi-agent/dependency-templates" : ".pi-worktrees")) continue;
        for (const entry of await entries(dir)) {
          if (!entry.isDirectory() || !pattern.test(entry.name)) continue;
          try {
            const item = await this.inspect(kind, join(dir, entry.name), grace);
            if (!item) continue;
            yield await this.measureItem(item);
          } catch (e) {
            if (kind === "worktree" && retained) {
              const reason = e instanceof Retain ? e.reason : "other";
              retained[reason] = (retained[reason] ?? 0) + 1;
            }
            const error = e as NodeJS.ErrnoException;
            skipped.push({ tier: tier(kind), label: entry.name, reason: error.code || error instanceof SyntaxError ? "无法核实目录或交付状态" : error.message });
          }
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.opts.log?.("无法扫描清理目录 " + kind);
      }
    }
  }

  async remove(item: WorkspaceItem, grace: number) {
    const current = await this.inspect(item.kind, item.path, grace).catch(() => null);
    if (!current || current.fingerprint !== item.fingerprint) return false;
    if (item.kind === "worktree") {
      if (await this.protected(item.path, true) || this.opts.worktreeSessionState?.(item.name) === "active") return false;
      // Git 保留本地分支，拒绝带改动或上锁的副本。绝不回退到强删。
      if (!(await readdir(item.path)).length) await rmdir(item.path);
      else {
        const remove = async () => {
          const state = this.opts.worktreeSessionState?.(item.name);
          if (state === "active" || (current.drafts && state !== "archived")) throw new Error("会话状态已变化");
          await this.git("worktree", "remove", item.path);
        };
        if (current.drafts) await preserveSessionDrafts(item.path, remove);
        else await remove();
      }
    } else {
      await rm(item.path, { recursive: true });
    }
    return true;
  }
}
