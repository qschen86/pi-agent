import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesignPolishResult } from "../src/design-polish.js";
import { ENFORCEMENT_PROMPT_MARK } from "../src/memory-enforcement.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

const failed = (): DesignPolishResult => ({ status: "failed", routes: ["/open-source-release"], advisories: [], shots: [], problems: [{ route: "/open-source-release", viewport: "phone", theme: "light", state: "initial", kind: "text-overlap", detail: "h1 与 p 互相覆盖", where: "h1 × p" }] });
const passed = (): DesignPolishResult => ({ status: "passed", routes: ["/open-source-release"], advisories: [], problems: [], shots: [] });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("manager: 交付前自动打磨 L1", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  let calls: Array<{ root: string; changed: string[]; attempt: number | undefined; background?: boolean }>;
  let results: Array<DesignPolishResult | "throw">;
  const put = (rel: string, text: string) => { mkdirSync(dirname(join(ws, rel)), { recursive: true }); writeFileSync(join(ws, rel), text); };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ws });
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-polish-")); ws = join(dir, "work"); mkdirSync(ws);
    put("apps/web/.design/ratchet-baseline.json", "{}"); put("docs/design/ui-principles.md", "# p"); put("apps/web/public/open-source-release.js", "// v1\n");
    git("init", "-q"); git("add", "-A"); git("commit", "-qm", "init");
    driver = new FakeDriver("codex"); calls = []; results = [];
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
    mgr.setDesignDriftChecker(() => []); // 打磨挂在设计漂移守护上，两者一起注入
    mgr.setDesignPolishChecker(async (root, changed, meta) => {
      calls.push({ root, changed: [...changed], attempt: meta?.attempt, ...(meta?.background ? { background: true } : {}) });
      const next = results.shift() ?? passed();
      if (next === "throw") throw new Error("boom");
      return next;
    });
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });
  const start = async (prompt = "重做开源发布页") => {
    const { session } = await mgr.create({ idempotencyKey: "dp-create-1", runtimeKind: "codex", workspace: ws, title: "t", prompt, confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    await until(() => driver.turns.length === 1);
    return session.platformSessionId;
  };
  const finish = (n: number, text = "已改好。") => {
    driver.turns[n]!.sink.event({ key: `msg-${n}`, kind: "message", role: "assistant", text, source: "stream", parserVersion: "t", availability: "recorded" });
    driver.turns[n]!.finish({ status: "completed" });
  };
  const notices = (pid: string) => mgr.store.events(pid).filter((e) => e.key.startsWith("design-polish:")).map((e) => e.text ?? "");

  it("a clean result leaves one pass notice and no extra turn", async () => {
    const pid = await start();
    put("apps/web/public/open-source-release.js", "// v2\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ changed: ["apps/web/public/open-source-release.js"], attempt: 0 });
    expect(driver.turns).toHaveLength(1);
    expect(notices(pid).some((t) => t.startsWith("界面检查通过"))).toBe(true);
  }, 60000);

  it("blocking problems are sent back with route, element and combos; a fix ends the chain", async () => {
    results.push(failed(), passed());
    const pid = await start();
    put("apps/web/public/open-source-release.js", "// v2\n");
    finish(0);
    await until(() => driver.turns.length === 2, 15000);
    const feedback = driver.turns[1]!.args.prompt;
    expect(feedback).toContain(ENFORCEMENT_PROMPT_MARK);
    expect(feedback).toContain("#/open-source-release");
    expect(feedback).toContain("h1 × p");
    expect(feedback).toContain("手机浅色首屏");
    put("apps/web/public/open-source-release.js", "// v3\n");
    finish(1, "已修。");
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(2);
    expect(calls.map((c) => c.attempt)).toEqual([0, 1]);
    expect(notices(pid).some((t) => t.startsWith("界面检查通过"))).toBe(true);
  }, 60000);

  it("problem notices carry each problem for 「不用修」; a pass that used precedents says how many", async () => {
    results.push(failed(), { ...passed(), ruled: [{ ...failed().problems[0]!, rulingId: "r1" }] });
    const pid = await start();
    put("apps/web/public/open-source-release.js", "// v2\n");
    finish(0);
    await until(() => driver.turns.length === 2, 15000);
    const card = mgr.store.events(pid).find((e) => e.key.startsWith("design-polish:") && e.designPolish)?.designPolish;
    expect(card?.problems[0]).toMatchObject({ appId: "heji-web", route: "/open-source-release", kind: "text-overlap", element: "h1 × p" });
    expect(card?.problems[0]!.combos).toContain("手机浅色首屏");
    put("apps/web/public/open-source-release.js", "// v3\n");
    finish(1, "已修。");
    await until(() => notices(pid).some((t) => t.startsWith("界面检查通过")), 15000);
    expect(notices(pid).find((t) => t.startsWith("界面检查通过"))).toContain("按先例放行 1 处");
  }, 60000);

  it("a pass whose screenshots differ from the visual baselines says so in the notice", async () => {
    results.push({ ...passed(), visual: { compareId: "c1", changed: 2, added: 1, pages: ["/open-source-release"] } });
    const pid = await start();
    put("apps/web/public/open-source-release.js", "// v2\n");
    finish(0);
    await until(() => notices(pid).some((t) => t.startsWith("界面检查通过")), 15000);
    expect(notices(pid).find((t) => t.startsWith("界面检查通过"))).toContain("2 张画面和基准不同、1 张新画面还没有基准，到 设置 → 设计 harness → 视觉基准 确认");
  }, 60000);

  it("stops after two reminders and leaves a notice instead of looping", async () => {
    results.push(failed(), failed(), failed());
    const pid = await start();
    put("apps/web/public/open-source-release.js", "// v2\n");
    finish(0);
    await until(() => driver.turns.length === 2, 15000);
    put("apps/web/public/open-source-release.js", "// v3\n"); finish(1, "还在");
    await until(() => driver.turns.length === 3, 15000);
    put("apps/web/public/open-source-release.js", "// v4\n"); finish(2, "仍在");
    await until(() => notices(pid).some((t) => t.startsWith("界面检查仍有")), 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(3);
  }, 60000);

  it("a skipped check is recorded as not-checked, never as a pass, and does not disturb the session", async () => {
    results.push({ status: "skipped", reason: "宿主没有 Playwright", routes: [], problems: [], advisories: [], shots: [] });
    const pid = await start();
    put("apps/web/public/open-source-release.js", "// v2\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(1);
    expect(notices(pid).some((t) => t.includes("没能运行") && t.includes("宿主没有 Playwright"))).toBe(true);
    expect(notices(pid).some((t) => t.startsWith("界面检查通过"))).toBe(false);
  }, 60000);

  it("a checker that throws does not disturb the session", async () => {
    results.push("throw");
    const pid = await start();
    put("apps/web/public/open-source-release.js", "// v2\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(1);
  }, 60000);

  it("a turn that touches no UI file never runs the polish check", async () => {
    const pid = await start("写个说明");
    put("README.md", "hi");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(calls).toHaveLength(0);
  }, 60000);

  it("without an installed checker nothing happens", async () => {
    mgr.setDesignPolishChecker(undefined);
    const pid = await start();
    put("apps/web/public/open-source-release.js", "// v2\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(calls).toHaveLength(0);
    expect(driver.turns).toHaveLength(1);
  }, 60000);

  describe("后台补查（v4.30 P0-d）", () => {
    const overBudget = (): DesignPolishResult => ({
      status: "skipped", reason: "x", routes: [], problems: [], advisories: [], shots: [],
      fileResults: [
        { path: "apps/web/public/open-source-release.js", status: "skipped", reason: "需要检查 7 个页面，超过本次 5 页预算，未获得完整覆盖", targets: Array.from({ length: 7 }, (_, i) => ({ appId: "heji-web", route: `/p${i}` })) },
        { path: "apps/web/public/other.css", status: "passed", targets: [{ appId: "heji-web", route: "/rt" }] },
      ],
    });
    const bgNotices = (pid: string) => mgr.store.events(pid).filter((e) => e.key.startsWith("design-polish-bg:")).map((e) => e.text ?? "");

    it("pages over the in-turn budget are queued in the background; found problems are reminded next turn", async () => {
      results.push(overBudget(), failed());
      const pid = await start();
      put("apps/web/public/open-source-release.js", "// v2\n");
      finish(0);
      await until(() => notices(pid).some((t) => t.startsWith("未验收：还有 7 个页面")), 15000);
      expect(notices(pid).at(-1)).toContain("正在后台补查（最多 10 分钟）");
      await until(() => bgNotices(pid).length > 0, 15000);
      await Promise.all([...mgr.designPolishBgTasks]);
      expect(calls).toHaveLength(2);
      expect(calls[1]).toMatchObject({ changed: ["apps/web/public/open-source-release.js"], background: true });
      expect(bgNotices(pid)[0]).toContain("后台补查发现 1 类界面问题");
      expect(driver.turns).toHaveLength(1);   // 只提醒，不自动续轮
      await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
      await mgr.sendTurn(pid, { idempotencyKey: "dp-background-turn-2", prompt: "接着改", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
      await until(() => driver.turns.length === 2, 15000);
      expect(driver.turns[1]!.args.prompt).toContain("后台补查");
      expect(driver.turns[1]!.args.prompt).toContain("h1 × p");
      const reminder = mgr.store.events(pid).find((e) => e.key.startsWith("platform-design-polish-bg:"));
      expect(reminder?.injection?.label).toBe("界面补查提醒");
    }, 60000);

    it("a background run that passes says so; one that runs out of time stays 未验收", async () => {
      results.push(overBudget(), passed());
      const pid = await start();
      put("apps/web/public/open-source-release.js", "// v2\n");
      finish(0);
      await until(() => bgNotices(pid).length > 0, 15000);
      expect(bgNotices(pid)[0]).toMatch(/^后台补查完成：1 个页面都通过/);

      results.push(overBudget(), { ...overBudget(), reason: "后台补查到了 10 分钟上限" });
      await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
      await mgr.sendTurn(pid, { idempotencyKey: "dp-background-turn-3", prompt: "再改", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
      await until(() => driver.turns.length === 2, 15000);
      put("apps/web/public/open-source-release.js", "// v3\n");
      finish(1);
      await until(() => bgNotices(pid).some((t) => t.startsWith("未验收：后台补查后还有 7 个页面没查")), 15000);
    }, 60000);

    it("other skip reasons are not sent to the background", async () => {
      results.push({ ...overBudget(), fileResults: [{ path: "apps/web/public/open-source-release.js", status: "skipped", reason: "预览起不来", targets: [{ appId: "heji-web", route: "/x" }] }], reason: "预览起不来" });
      const pid = await start();
      put("apps/web/public/open-source-release.js", "// v2\n");
      finish(0);
      await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
      await tick(100);
      expect(calls).toHaveLength(1);
      expect(notices(pid).some((t) => t.includes("没能运行") && t.includes("预览起不来"))).toBe(true);
    }, 60000);
  });
});
