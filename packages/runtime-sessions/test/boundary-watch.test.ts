import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attributeBoundary, boundaryChanges, boundaryNotice, snapshotBoundary, type BoundarySession } from "../src/boundary-watch.js";
import { sessionWorktreePath } from "../src/worktree.js";

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boundary-watch-")));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.test"); git(root, "config", "user.name", "test");
  writeFileSync(join(root, "a.txt"), "a\n"); writeFileSync(join(root, "b.txt"), "b\n");
  git(root, "add", "."); git(root, "commit", "-qm", "base");
  const mine = sessionWorktreePath(root, "rt-mine0000000000"), other = sessionWorktreePath(root, "rt-other000000000");
  git(root, "worktree", "add", "-qb", "pi/rt-mine0000000000", mine);
  git(root, "worktree", "add", "-qb", "pi/rt-other000000000", other);
  return { root, mine, other, git };
}

const turn = (startedAt: number, endedAt?: number, status = "completed") => ({ startedAt: new Date(startedAt).toISOString(), ...(endedAt !== undefined ? { endedAt: new Date(endedAt).toISOString() } : {}), status });

describe("越界写入检查", () => {
  it("发现回合期间主检出目录和其他会话 worktree 的已跟踪文件变化；自己的 worktree、未跟踪文件不算；被还原的也算", async () => {
    const { root, mine, other } = repo();
    try {
      writeFileSync(join(root, "b.txt"), "human edit before turn\n");
      const before = await snapshotBoundary(root, mine);
      expect(before?.trees.map((t) => t.path).sort()).toEqual([other, root].sort());
      writeFileSync(join(root, "a.txt"), "changed in main\n");
      writeFileSync(join(root, "b.txt"), "b\n");               // 本轮前就脏的文件被还原
      writeFileSync(join(other, "a.txt"), "changed in other\n");
      writeFileSync(join(mine, "a.txt"), "own worktree\n");   // 自己的 worktree：不算
      writeFileSync(join(root, "new.txt"), "untracked\n");    // 未跟踪：不算
      const after = await snapshotBoundary(root, mine);
      const changes = boundaryChanges(before!, after!);
      expect(changes.find((c) => c.main)).toMatchObject({ path: root, files: ["a.txt", "b.txt"], preDirty: ["b.txt"] });
      expect(changes.find((c) => !c.main)).toMatchObject({ path: other, files: ["a.txt"] });
      expect(changes).toHaveLength(2);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("回合期间没有变化：返回空", async () => {
    const { root, mine } = repo();
    try {
      writeFileSync(join(root, "a.txt"), "dirty but untouched\n");
      const before = await snapshotBoundary(root, mine);
      const after = await snapshotBoundary(root, mine);
      expect(boundaryChanges(before!, after!)).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("归属：树主人同时在跑就跳过；别的会话同时在跑记 shared，没有记 solo", () => {
    const root = "/repo", start = 1_000_000, end = start + 60_000;
    const changes = [
      { path: root, main: true, files: ["a.txt"], preDirty: [] },
      { path: "/repo/.pi-worktrees/rt-other", main: false, files: ["x.ts"], preDirty: [] }
    ];
    const me: BoundarySession = { platformSessionId: "rt-mine", workspace: "/repo/.pi-worktrees/rt-mine", worktreePath: "/repo/.pi-worktrees/rt-mine", turns: [turn(start)] };
    const otherIdle: BoundarySession = { platformSessionId: "rt-other", workspace: "/repo/.pi-worktrees/rt-other", worktreePath: "/repo/.pi-worktrees/rt-other", turns: [turn(start - 600_000, start - 300_000)] };
    const otherRunning: BoundarySession = { ...otherIdle, turns: [turn(start - 10_000, undefined, "running")] };
    const mainSession: BoundarySession = { platformSessionId: "rt-main", workspace: "/repo/apps/web", turns: [turn(start + 5_000, start + 20_000)] };
    const elsewhere: BoundarySession = { platformSessionId: "rt-x", workspace: "/another/repo", turns: [turn(start, end)] };

    const solo = attributeBoundary(changes, { pid: "rt-mine", repoRoot: root, start, end, sessions: [me, otherIdle, elsewhere] });
    expect(solo).toMatchObject({ confidence: "solo", concurrent: [] });
    expect(solo.changes).toHaveLength(2);

    const ownerBusy = attributeBoundary(changes, { pid: "rt-mine", repoRoot: root, start, end, sessions: [me, otherRunning] });
    expect(ownerBusy).toMatchObject({ confidence: "shared", concurrent: ["rt-other"] });
    expect(ownerBusy.changes.map((c) => c.path)).toEqual([root]);

    const mainBusy = attributeBoundary(changes, { pid: "rt-mine", repoRoot: root, start, end, sessions: [me, otherIdle, mainSession] });
    expect(mainBusy.changes.map((c) => c.path)).toEqual(["/repo/.pi-worktrees/rt-other"]);
    expect(mainBusy.confidence).toBe("shared");
  });

  it("只盯主检出目录和登记中的会话 worktree：未登记的 git worktree 变了不算", async () => {
    const { root, mine, other, git } = repo();
    const live = join(root, "..", `live-${Date.now()}`);
    try {
      git(root, "worktree", "add", "--detach", "-q", live, "HEAD");
      const before = await snapshotBoundary(root, mine, [mine, other]);
      expect(before?.trees.map((t) => t.path).sort()).toEqual([other, root].sort());
      writeFileSync(join(live, "a.txt"), "live service refresh\n");
      writeFileSync(join(other, "a.txt"), "other session edit\n");
      const after = await snapshotBoundary(root, mine, [mine, other]);
      expect(boundaryChanges(before!, after!)).toMatchObject([{ path: other, main: false, files: ["a.txt"] }]);
      const registeredOnlyOther = await snapshotBoundary(root, mine, [other]);
      expect(registeredOnlyOther?.trees.map((t) => t.path).sort()).toEqual([other, root].sort());
      const onlyMine = await snapshotBoundary(root, mine, [mine]);
      expect(onlyMine?.trees.map((t) => t.path)).toEqual([root]);
      writeFileSync(join(root, "a.txt"), "main edit\n");
      const afterMain = await snapshotBoundary(root, mine, [other]);
      expect(boundaryChanges(registeredOnlyOther!, afterMain!).map((c) => c.path)).toEqual([root]);
    } finally { git(root, "worktree", "remove", "--force", live); rmSync(root, { recursive: true, force: true }); }
  });

  it("通知：写清哪棵树哪些文件、能不能确定是本会话，只记录不拦截", () => {
    const a = { confidence: "solo" as const, concurrent: [], changes: [{ path: "/repo", main: true, files: ["apps/web/public/app.js", "b.txt"], preDirty: ["b.txt"] }] };
    expect(boundaryNotice(a)).toContain("主检出目录 /repo（apps/web/public/app.js、b.txt）");
    expect(boundaryNotice(a)).toContain("没有别的会话在跑");
    expect(boundaryNotice(a)).toContain("只记录，不拦截");
    expect(boundaryNotice({ ...a, confidence: "shared", concurrent: ["rt-x"] })).toContain("不一定是本会话改的");
  });
});
