import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesignPolishResult } from "../src/design-polish.js";
import type { DesignVisualReviewResult } from "../src/design-review.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { settleTurnGates, withTurnGate } from "../src/turn-gates.js";
import type { ProjectedEvent } from "../src/types.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("回合门禁结果：并进结束事件、按门禁全部跑完记结束时刻", () => {
  const end = { key: "turn:1", kind: "turn-status", status: "completed", turnNo: 1 } as unknown as ProjectedEvent;
  it("同一道门禁按 id 覆盖；平台核验没结束或还有 running 时不记结束时刻", () => {
    const pending = withTurnGate({ ...end, completionPending: true }, { id: "design-drift", state: "passed" }, "2026-12-10T00:00:01Z");
    expect(pending.gatesSettledAt).toBeUndefined();
    const running = withTurnGate({ ...pending, completionPending: false }, { id: "design-review", state: "running" }, "2026-12-10T00:00:02Z");
    expect(running.gatesSettledAt).toBeUndefined();
    const done = withTurnGate(running, { id: "design-review", state: "advisory", summary: "2 条问题" }, "2026-12-10T00:01:00Z");
    expect(done.gates!.map((g) => [g.id, g.group, g.state, g.passed, g.failed])).toEqual([["design-drift", "design", "passed", 1, 0], ["design-review", "design", "advisory", 0, 0]]);
    expect(done.gatesSettledAt).toBe("2026-12-10T00:01:00Z");
    const memory = withTurnGate(done, { id: "memory", state: "failed", passed: 2, failed: 1, attempts: 2 }, "2026-12-10T00:01:01Z");
    expect(memory.gates!.find((g) => g.id === "memory")).toMatchObject({ group: "dev", passed: 2, failed: 1, attempts: 2 });
    expect(settleTurnGates({ ...end, completionPending: true }, "x").gatesSettledAt).toBeUndefined();
  });
});

describe("manager：门禁结果记在本轮结束事件上，后台视觉评审跑完才算本轮完成", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  let release: ((r: DesignVisualReviewResult) => void) | undefined;
  let drift: () => { file: string; rule: string; key: string; lines: number[]; hint: string }[];
  const put = (rel: string, text: string) => { mkdirSync(dirname(join(ws, rel)), { recursive: true }); writeFileSync(join(ws, rel), text); };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ws });
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-gates-")); ws = join(dir, "work"); mkdirSync(ws);
    put("apps/web/.design/ratchet-baseline.json", "{}"); put("docs/design/ui-principles.md", "# p"); put("apps/web/public/notes.js", "// a\n");
    git("init", "-q"); git("add", "-A"); git("commit", "-qm", "init");
    driver = new FakeDriver("codex");
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
    drift = () => [];
    mgr.setDesignDriftChecker(() => drift() as never);
    const polish: DesignPolishResult = { status: "passed", routes: ["/notes"], advisories: [], problems: [], shots: [".design-polish/shots/a.png"] };
    mgr.setDesignPolishChecker(async () => polish);
    mgr.setDesignVisualReviewer(() => new Promise((resolve) => { release = resolve; }));
  });
  afterEach(async () => { release?.({ status: "ok", reviewId: "x", findings: [], shots: 1 }); mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });
  const start = async () => {
    const { session } = await mgr.create({ idempotencyKey: "gates-create-1", runtimeKind: "codex", workspace: ws, title: "t", prompt: "把笔记页改一下", confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    await until(() => driver.turns.length === 1);
    return session.platformSessionId;
  };
  const finish = (n: number) => {
    driver.turns[n]!.sink.event({ key: `msg-${n}`, kind: "message", role: "assistant", text: "已改好。", source: "stream", parserVersion: "t", availability: "recorded" });
    driver.turns[n]!.finish({ status: "completed" });
  };
  const endOf = (pid: string, turnNo: number) => mgr.store.events(pid).find((e) => e.kind === "turn-status" && e.turnNo === turnNo)!;

  it("开发 / 设计门禁通过的也记一条；视觉评审在后台跑时结束事件没有结束时刻，跑完补上", async () => {
    const pid = await start();
    put("apps/web/public/notes.js", "// b\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await until(() => !!release, 15000);
    const checking = endOf(pid, 1);
    expect(checking.completionPending).toBe(false);
    expect(checking.turnStartedAt).toBe(mgr.store.binding(pid)!.turns[0]!.startedAt);
    const states = Object.fromEntries(checking.gates!.map((g) => [g.id, g.state]));
    expect(states).toMatchObject({ "design-drift": "passed", "design-polish": "passed", "design-review": "running", deliverables: "passed" });
    expect(checking.gates!.find((g) => g.id === "deliverables")!.group).toBe("dev");
    expect(checking.gatesSettledAt).toBeUndefined();

    release!({ status: "ok", reviewId: "r1", shots: 1, findings: [{ severity: "major", category: "hierarchy", appId: "heji-web", route: "/notes", viewport: "phone", theme: "light", where: "顶部", message: "抢视线" }] });
    await until(() => !!endOf(pid, 1).gatesSettledAt, 15000);
    const done = endOf(pid, 1);
    expect(done.gates!.find((g) => g.id === "design-review")).toMatchObject({ state: "advisory", passed: 0, failed: 0 });
    expect(Date.parse(done.gatesSettledAt!)).toBeGreaterThanOrEqual(Date.parse(done.occurredAt!));
    expect(driver.turns).toHaveLength(1);
  }, 60000);

  it("设计规范补救用尽：最后一轮的结束事件记没通过和自动打回次数", async () => {
    drift = () => [{ file: "apps/web/public/notes.js", rule: "color-literal", key: "color|#123", lines: [1], hint: "改用变量" }];
    const pid = await start();
    put("apps/web/public/notes.js", "// b\n");
    finish(0);
    await until(() => driver.turns.length === 2, 15000);
    put("apps/web/public/notes.js", "// c\n");
    finish(1);
    await until(() => driver.turns.length === 3, 15000);
    put("apps/web/public/notes.js", "// d\n");
    finish(2);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    const gate = endOf(pid, 3).gates!.find((g) => g.id === "design-drift")!;
    expect(gate).toMatchObject({ state: "failed", failed: 1, passed: 0, attempts: 2 });
    expect(endOf(pid, 3).turnStartedAt).toBe(mgr.store.binding(pid)!.turns[0]!.startedAt);
  }, 60000);
});
