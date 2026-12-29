import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { RuntimeSessionManager } from "../src/manager.js";
import { DEFAULT_RUNTIME_PRIORITY, RUNTIME_KINDS } from "../src/types.js";
import { FakeDriver, until } from "./fake-driver.js";

it("retired runtimes cannot be selected or executed; stored sessions remain readable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "runtime-retirement-"));
  const codex = new FakeDriver("codex"), retired = new FakeDriver("claude-code");
  const mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex, "claude-code": retired }, skipRecovery: true, upgradeCheck: { kinds: [] } });
  try {
    expect(RUNTIME_KINDS).not.toContain("claude-code");
    expect(DEFAULT_RUNTIME_PRIORITY).not.toContain("claude-code");
    await expect(mgr.probe("claude-code")).rejects.toThrow(/已下线/);
    await expect(mgr.runUpgradeCheck("claude-code")).rejects.toThrow(/已下线/);
    mgr.updateSettings({ workspaceRoots: [dir] }, "test");
    const profile = await mgr.probe("codex");
    const created = await mgr.create({ idempotencyKey: "retirement-create", runtimeKind: "codex", workspace: dir, prompt: "历史内容", confirmedProfileVersion: profile.checkedAt }, "test");
    const id = created.session.platformSessionId;
    await until(() => codex.turns.length === 1);
    codex.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(id)!.status === "idle");
    mgr.store.updateBinding(id, b => { b.runtimeKind = "claude-code"; });
    const view = mgr.sessionView(id);
    expect(view.readOnly).toBe(true);
    expect(view.readOnlyReason).toMatch(/已下线/);
    expect(view.session.platformSessionId).toBe(id);
    await expect(mgr.sendTurn(id, { idempotencyKey: "retirement-resume", prompt: "继续", expectedRevision: view.session.bindingRevision }, "test")).rejects.toThrow(/已下线/);
    expect(retired.startCalls).toBe(0);
    expect(mgr.profiles().map(p => p.runtimeKind)).not.toContain("claude-code");
  } finally { mgr.shutdown(); rmSync(dir, { recursive: true, force: true }); }
});
