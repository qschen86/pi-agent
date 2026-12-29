/**
 * 自定义可用运行时（disabledRuntimes）：
 * - updateSettings 校验至少保留 1 个开启的运行时；
 * - 新建会话与接力（relay）到已停用运行时返回 409 RT_RUNTIME_DISABLED；
 * - 已有会话继续对话、归档、问答会话「开始改」（upgradeSession）及同 runtime 续接不受影响；
 * - allowDisabledRuntime（从已有单聊拉群保留原单聊成员）放行原单聊成员。
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RuntimeSessionManager, RuntimeError } from "../src/manager.js";
import { RUNTIME_KINDS } from "../src/types.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

let dir: string, ws: string, mgr: RuntimeSessionManager, drivers: Record<"codex" | "pi", FakeDriver>;
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "rt-disabled-"));
  ws = join(dir, "work");
  mkdirSync(ws);
  sh(ws, "init", "-q", "-b", "main");
  sh(ws, "config", "user.email", "t@example.test");
  sh(ws, "config", "user.name", "t");
  writeFileSync(join(ws, "a.txt"), "base\n");
  sh(ws, "add", "-A");
  sh(ws, "commit", "-q", "-m", "base");
  drivers = { codex: new FakeDriver("codex"), pi: new FakeDriver("pi") };
  mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers, skipRecovery: true });
  mgr.updateSettings({ workspaceRoots: [ws] }, "local");
  await mgr.probe("codex");
  await mgr.probe("pi");
});

afterEach(async () => {
  mgr.shutdown();
  await tick(35);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const key = () => `k-${randomUUID()}`;

describe("自定义可用运行时（disabledRuntimes）", () => {
  it("updateSettings 校验至少保留 1 个开启，且拒绝未知运行时", () => {
    expect(() => mgr.updateSettings({
      newSessionPreferences: { version: 1, drafts: {}, disabledRuntimes: [...RUNTIME_KINDS] },
    }, "local")).toThrow(/至少要保留 1 个开启的运行时/);

    expect(() => mgr.updateSettings({
      newSessionPreferences: { version: 1, drafts: {}, disabledRuntimes: ["invalid" as never] },
    }, "local")).toThrow(/不支持的运行时类型/);

    const saved = mgr.updateSettings({
      newSessionPreferences: { version: 1, drafts: {}, disabledRuntimes: ["pi", "pi"] },
    }, "local");
    expect(saved.newSessionPreferences?.disabledRuntimes).toEqual(["pi", "pi"]);
    expect(mgr.isRuntimeDisabled("pi")).toBe(true);
    expect(mgr.isRuntimeDisabled("codex")).toBe(false);
  });

  it("停用运行时后拦截新建与 preflightCreate（409 RT_RUNTIME_DISABLED），未停用的照常创建", async () => {
    mgr.updateSettings({
      newSessionPreferences: { version: 1, drafts: {}, disabledRuntimes: ["pi"] },
    }, "local");

    const createDisabled = mgr.create({
      idempotencyKey: key(),
      runtimeKind: "pi",
      workspace: ws,
      prompt: "hello",
      confirmedProfileVersion: mgr.profile("pi")!.checkedAt,
    }, "local");
    await expect(createDisabled).rejects.toMatchObject({ status: 409, code: "RT_RUNTIME_DISABLED" });

    expect(() => mgr.preflightCreate({
      runtimeKind: "pi",
      workspace: ws,
      prompt: "hello",
      confirmedProfileVersion: mgr.profile("pi")!.checkedAt,
    })).toThrow(RuntimeError);

    // 未停用的 codex 正常创建
    const created = await mgr.create({
      idempotencyKey: key(),
      runtimeKind: "codex",
      workspace: ws,
      prompt: "hello",
      confirmedProfileVersion: mgr.profile("codex")!.checkedAt,
    }, "local");
    expect(created.session.runtimeKind).toBe("codex");
    await until(() => drivers.codex.turns.length === 1);
    drivers.codex.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(created.session.platformSessionId)!.status === "idle");
  });

  it("已有会话续聊、问答会话「开始改」及允许标记不受停用影响；接力（relay）到已停用运行时被拦截", async () => {
    // 1. 停用前先建一个 codex 问答会话
    const { session } = await mgr.create({
      idempotencyKey: key(),
      runtimeKind: "codex",
      workspace: ws,
      title: "已有问答",
      prompt: "帮我看一下代码",
      confirmedProfileVersion: mgr.profile("codex")!.checkedAt,
      mode: "chat",
    }, "local");
    const pid = session.platformSessionId;
    await until(() => drivers.codex.turns.length === 1);
    drivers.codex.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(pid)!.status === "idle");

    // 2. 停用 codex
    mgr.updateSettings({
      newSessionPreferences: { version: 1, drafts: {}, disabledRuntimes: ["codex"] },
    }, "local");

    // 3. 已有会话继续对话正常
    await mgr.sendTurn(pid, { idempotencyKey: key(), prompt: "继续追问", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "local");
    await until(() => drivers.codex.turns.length === 2);
    drivers.codex.turns[1]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(pid)!.status === "idle");

    // 4. 问答会话「开始改」（upgradeSession）沿用原 runtime 不受停用拦截
    const upgraded = await mgr.upgradeSession(pid, { idempotencyKey: key(), prompt: "开始改吧" }, "local");
    const buildId = upgraded.session.platformSessionId;
    expect(upgraded.session.runtimeKind).toBe("codex");
    await until(() => drivers.codex.turns.length === 3);
    drivers.codex.turns[2]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(buildId)!.status === "idle");

    // 5. 接力（relay）到已停用的 codex 被拦截（409 RT_RUNTIME_DISABLED）
    await expect(mgr.handoffSession(buildId, {
      idempotencyKey: key(),
      prompt: "relay",
      reason: "relay",
      relay: { runtimeKind: "codex" },
    }, "local")).rejects.toMatchObject({ status: 409, code: "RT_RUNTIME_DISABLED" });

    // 6. 接力（relay）到已启用的 claude-code 正常通过
    const relayed = await mgr.handoffSession(buildId, {
      idempotencyKey: key(),
      prompt: "relay to pi",
      reason: "relay",
      relay: { runtimeKind: "pi" },
    }, "local");
    expect(relayed.session.runtimeKind).toBe("pi");
    await until(() => drivers["pi"].turns.length === 1);
    drivers["pi"].turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(relayed.session.platformSessionId)!.status === "idle");

    // 7. 内部 allowDisabledRuntime 放行（供已有单聊拉群保留原成员）
    expect(() => mgr.preflightCreate({
      runtimeKind: "codex",
      workspace: ws,
      prompt: "keep source member",
      confirmedProfileVersion: mgr.profile("codex")!.checkedAt,
      allowDisabledRuntime: true,
    })).not.toThrow();
  });
});
