import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { preserveSessionDrafts, removeSessionWorktree, sessionWorktreePath } from "../src/worktree.js";

it.each([false, true])("archive removes dirty, unmerged worktree and branch, even with tampered git=%s", async (tampered) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "archive-worktree-")));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.test"); git("config", "user.name", "test");
    writeFileSync(join(root, "base.txt"), "preserve base");
    git("add", "."); git("commit", "-qm", "base");
    const id = "rt-0123456789abcdef", branch = `pi/${id}`, path = sessionWorktreePath(root, id);
    git("worktree", "add", "-qb", branch, path);
    writeFileSync(join(path, "unmerged.txt"), "discard unmerged");
    execFileSync("git", ["-C", path, "add", "."]);
    execFileSync("git", ["-C", path, "commit", "-qm", "unmerged"]);
    writeFileSync(join(path, "dirty.txt"), "discard uncommitted");
    if (tampered) writeFileSync(join(path, ".git"), `gitdir: ${join(root, ".git")}\n`);
    await removeSessionWorktree(root, path, branch);
    expect(existsSync(path)).toBe(false);
    expect(git("branch", "--list", branch).trim()).toBe("");
    expect(git("worktree", "list", "--porcelain")).not.toContain(path);
    expect(existsSync(join(root, "base.txt"))).toBe(true);
    // Cleanup remains idempotent for a repeated archive request.
    await removeSessionWorktree(root, path, branch);
    await expect(removeSessionWorktree(root, root, branch)).rejects.toThrow("拒绝删除");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("设计稿在回收失败时原路恢复，托管副本归档后保留原路径", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "archive-drafts-")));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.test"); git("config", "user.name", "test");
    git("commit", "-qm", "base", "--allow-empty");
    const id = "rt-0123456789abcdef", branch = "pi/" + id, path = sessionWorktreePath(root, id);
    git("worktree", "add", "-qb", branch, path);
    const dir = join(path, ".ui-refinement-runs/demo"), file = join(dir, "preview.html");
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, "draft");
    await expect(preserveSessionDrafts(path, async () => {
      expect(existsSync(file)).toBe(false);
      throw new Error("interrupted");
    })).rejects.toThrow("interrupted");
    expect(readFileSync(file, "utf8")).toBe("draft");
    await removeSessionWorktree(root, path, branch);
    expect(readdirSync(path)).toEqual([".ui-refinement-runs"]);
    expect(readFileSync(file, "utf8")).toBe("draft");
    expect(git("worktree", "list", "--porcelain")).not.toContain(path);
    expect(git("branch", "--list", branch).trim()).toBe("");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
