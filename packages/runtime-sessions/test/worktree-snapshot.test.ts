import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sessionWorktreeTree, trustedGitDir } from "../src/worktree.js";

it("部署快照跨秒后仍识别与索引同一秒的等长改写，且不修改真实暂存区", async () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "deploy-tree-")));
  const path = join(repo, "session");
  const git = (cwd: string, ...args: string[]) => execFileSync("git",
    ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  try {
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "core.trustctime", "false");
    git(repo, "config", "core.checkStat", "minimal");
    writeFileSync(join(repo, "a.ts"), "v3");
    git(repo, "add", "a.ts");
    git(repo, "commit", "-qm", "base");
    git(repo, "worktree", "add", "-q", "--detach", path, "HEAD");
    const file = join(path, "a.ts");
    const index = join(await trustedGitDir(repo, path), "index");
    // 固定在过去的同一秒，复现写入索引后立即改写文件、稍后才取快照的时序。
    const stamp = 1_700_000_000;
    writeFileSync(file, "v2");
    utimesSync(file, stamp, stamp);
    git(path, "add", "a.ts");
    utimesSync(index, stamp, stamp);
    const staged = readFileSync(index);
    writeFileSync(file, "v3");
    utimesSync(file, stamp, stamp);

    const tree = await sessionWorktreeTree(repo, path);
    expect(tree).toBe(git(repo, "rev-parse", "HEAD^{tree}"));
    expect(await sessionWorktreeTree(repo, path)).toBe(tree);
    writeFileSync(file, "v4");
    utimesSync(file, stamp, stamp);
    expect(await sessionWorktreeTree(repo, path)).not.toBe(tree);
    expect(readFileSync(index)).toEqual(staged);
    expect(statSync(index).mtimeMs).toBe(stamp * 1000);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
