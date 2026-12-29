import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { RuntimeSessionManager } from "../src/manager.js";
import { reapWorkspacePreviews } from "../src/preview-reaper.js";
import { FakeDriver, tick, until } from "./fake-driver.js";

it("会话退出回收工作区里登记且未停止的预览/页面服务，先停网关再按进程组停服务", () => {
  const root = mkdtempSync(join(tmpdir(), "preview-reaper-"));
  try {
    const run = (id: string) => {
      const dir = join(root, ".ui-refinement-runs", id);
      mkdirSync(dir, { recursive: true });
      return dir;
    };
    // 页面服务（start-target）：detached 启动，pid 即进程组组长
    writeFileSync(join(run("ui-20261225-1000-aaaa"), "server.json"), JSON.stringify({
      appId: "heji-web", pid: 4321, publicPreview: { pid: 9876 }, startedAt: "2026-12-25T10:00:00+08:00"
    }));
    // 原型预览（preview.mjs），已停止的不能再发信号
    writeFileSync(join(run("ui-20261225-1001-bbbb"), "preview-server.json"), JSON.stringify({ pid: 5555 }));
    writeFileSync(join(run("ui-20261225-1002-cccc"), "preview-server.json"), JSON.stringify({ pid: 6666, stoppedAt: "2026-12-25T10:05:00+08:00" }));
    // 非法 pid 不允许变成 0 / 1 / 负数组信号
    writeFileSync(join(run("ui-20261225-1003-dddd"), "server.json"), JSON.stringify({ pid: 0, publicPreview: { pid: -1 } }));

    const calls: Array<[number, string]> = [];
    const kill = vi.fn((pid: number, signal: NodeJS.Signals) => {
      calls.push([pid, signal]);
      if (pid === -4321) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); // 组不在时退回停单个进程
    });
    const stopped = reapWorkspacePreviews(root, kill);
    expect(calls).toContainEqual([9876, "SIGTERM"]);
    expect(calls).toContainEqual([-4321, "SIGTERM"]);
    expect(calls).toContainEqual([4321, "SIGTERM"]);
    expect(calls).toContainEqual([-5555, "SIGTERM"]);
    expect(calls.every(([pid]) => pid !== 0 && pid !== 1 && pid !== -1 && pid !== 6666)).toBe(true);
    expect(stopped).toEqual(expect.arrayContaining([9876, 4321, 5555]));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("工作区没有运行记录或记录损坏时安静返回，不影响会话收尾", () => {
  const root = mkdtempSync(join(tmpdir(), "preview-reaper-bad-"));
  try {
    expect(reapWorkspacePreviews(root)).toEqual([]);
    const dir = join(root, ".ui-refinement-runs", "ui-20261225-1000-eeee");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "server.json"), "{not json");
    expect(reapWorkspacePreviews(root)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("会话归档时回收该工作区里还挂着的预览/页面服务进程", async () => {
  const root = mkdtempSync(join(tmpdir(), "preview-reaper-archive-"));
  const ws = join(root, "work");
  mkdirSync(ws, { recursive: true });
  const driver = new FakeDriver("codex");
  const mgr = new RuntimeSessionManager({ dataDir: join(root, "data"), drivers: { codex: driver }, skipRecovery: true });
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  let child: ReturnType<typeof spawn> | undefined;
  try {
    mgr.updateSettings({ workspaceRoots: [ws] }, "test");
    await mgr.probe("codex");
    const { session } = await mgr.create({ idempotencyKey: `reap-${randomUUID()}`, runtimeKind: "codex", workspace: ws, title: "t", prompt: "改一下", confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    await until(() => driver.turns.length === 1, 5000);
    const turn = driver.turns[0]!;
    driver.fingerprints.set(turn.nativeId, "fp-after-1");
    turn.finish({ status: "completed" });
    const id = session.platformSessionId;
    await until(() => mgr.store.binding(id)?.status === "idle", 5000);

    // 模拟技能脚本留在工作区的预览：detached 起的进程 + server.json 记录
    child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    const run = join(ws, ".ui-refinement-runs", "ui-20261225-1000-ffff");
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, "server.json"), JSON.stringify({ appId: "heji-web", pid: child.pid, startedAt: "2026-12-25T10:00:00+08:00" }));
    expect(alive(child.pid!)).toBe(true);

    await mgr.archive(id, true, "test");
    await until(() => !alive(child!.pid!), 5000);
    expect(alive(child.pid!)).toBe(false);
  } finally {
    if (child?.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 已退出 */ } }
    mgr.shutdown();
    await tick(35);
    rmSync(root, { recursive: true, force: true });
  }
});
