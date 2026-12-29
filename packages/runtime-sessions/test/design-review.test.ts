import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesignPolishResult } from "../src/design-polish.js";
import { DESIGN_CONTEXT_MARK } from "../src/design-drift.js";
import { MAX_REVIEW_SHOWN, designVisualLine, designVisualReminderBlock, type DesignVisualFinding, type DesignVisualReviewInput, type DesignVisualReviewResult } from "../src/design-review.js";
import { USER_MESSAGE_MARK } from "../src/platform-skills.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

const f = (o: Partial<DesignVisualFinding> = {}): DesignVisualFinding => ({ severity: "major", category: "hierarchy", appId: "heji-web", route: "/notes", viewport: "phone", theme: "light", where: "顶部操作区", message: "两个主按钮抢视线", ...o });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("视觉评审提醒文案", () => {
  it("一行写清页面、视口主题、位置与问题；超过上限折叠并指向设计 harness", () => {
    expect(designVisualLine(f())).toContain("/notes");
    expect(designVisualLine(f())).toContain("顶部操作区");
    const many = Array.from({ length: MAX_REVIEW_SHOWN + 2 }, (_, i) => f({ where: `位置${i}`, fix: "降级一个", rule: "原则 2" }));
    const block = designVisualReminderBlock(many);
    expect(block.startsWith(DESIGN_CONTEXT_MARK)).toBe(true);
    expect(block).toContain("（建议：降级一个）〔原则 2〕");
    expect(block).toContain(`另有 2 条`);
    expect(block).not.toContain(`位置${MAX_REVIEW_SHOWN}`);
    expect(block).toContain("可能看错");
  });
});

describe("manager：回合末视觉评审只记录、下一轮提醒，不续发", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  let inputs: DesignVisualReviewInput[];
  let next: DesignVisualReviewResult | "throw";
  let polish: DesignPolishResult;
  const put = (rel: string, text: string) => { mkdirSync(dirname(join(ws, rel)), { recursive: true }); writeFileSync(join(ws, rel), text); };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ws });
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-review-")); ws = join(dir, "work"); mkdirSync(ws);
    put("apps/web/.design/ratchet-baseline.json", "{}"); put("docs/design/ui-principles.md", "# p"); put("apps/web/public/notes.js", "// a\n");
    git("init", "-q"); git("add", "-A"); git("commit", "-qm", "init");
    driver = new FakeDriver("codex"); inputs = [];
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
    mgr.setDesignDriftChecker(() => []);
    polish = { status: "passed", routes: ["/notes"], advisories: [], problems: [], shots: [".design-polish/shots/heji-web-notes-phone-light-initial.png"] };
    mgr.setDesignPolishChecker(async () => polish);
    next = { status: "ok", reviewId: "r1", findings: [], shots: 1 };
    mgr.setDesignVisualReviewer(async (input) => { inputs.push(input); if (next === "throw") throw new Error("boom"); return next; });
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });
  const start = async (prompt = "把笔记页改一下") => {
    const { session } = await mgr.create({ idempotencyKey: "review-create-1", runtimeKind: "codex", workspace: ws, title: "t", prompt, confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    await until(() => driver.turns.length === 1);
    return session.platformSessionId;
  };
  const finish = (n: number, text = "已改好。") => {
    driver.turns[n]!.sink.event({ key: `msg-${n}`, kind: "message", role: "assistant", text, source: "stream", parserVersion: "t", availability: "recorded" });
    driver.turns[n]!.finish({ status: "completed" });
  };
  const send = async (pid: string, key: string, prompt: string) => {
    await mgr.sendTurn(pid, { idempotencyKey: key, prompt, expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
  };

  const backgroundCheck = (result: DesignPolishResult) => {
    let first = true;
    mgr.setDesignPolishChecker(async () => {
      if (!first) return result;
      first = false;
      return { status: "skipped", reason: "本轮页面预算不足", routes: [], problems: [], advisories: [], shots: [],
        fileResults: [{ path: "apps/web/public/notes.js", status: "skipped", reason: "需要检查 7 个页面，超过本次 5 页预算，未获得完整覆盖", targets: [{ appId: "heji-web", route: "/notes" }] }] };
    });
  };

  it("回合内有状态或交互漏查只补一次，补查仍不完整保留提醒", async () => {
    const calls: boolean[] = [];
    mgr.setDesignPolishChecker(async (_root, _changed, meta) => {
      calls.push(!!meta?.background);
      return { ...polish, fileResults: [{ path: "apps/web/public/notes.js", status: "passed", scope: "sample", incomplete: true, targets: [{ appId: "heji-web", route: "/notes" }] }] };
    });
    const pid = await start();
    put("apps/web/public/notes.js", "// partial check\n");
    finish(0);
    await until(() => calls.length > 0, 15000);
    await tick(50);
    await Promise.all([...mgr.designPolishBgTasks]);
    expect(calls).toEqual([false, true]);
    const events = mgr.store.events(pid);
    expect(events.find((e) => e.key === "design-polish-bg:1")?.text).toContain("仍有");
    expect(events.find((e) => e.kind === "turn-status" && e.turnNo === 1)?.gates?.find((g) => g.id === "design-polish")).toMatchObject({ state: "advisory" });
  }, 60000);

  it("后台补查通过后评审同一工作区截图并回写原轮次门禁，评审期间不提前结算", async () => {
    backgroundCheck(polish);
    let release!: (value: DesignVisualReviewResult) => void;
    mgr.setDesignVisualReviewer(async (input) => {
      inputs.push(input);
      return new Promise((resolve) => { release = resolve; });
    });
    const pid = await start();
    put("apps/web/public/notes.js", "// background fix\n");
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.key === "design-polish-bg:1"), 15000);
    await Promise.all([...mgr.designPolishBgTasks]);
    expect(inputs).toEqual([expect.objectContaining({ root: ws, shots: polish.shots, routes: polish.routes, platformSessionId: pid, turnNo: 1, source: "turn-end" })]);
    const end = () => mgr.store.events(pid).find((e) => e.kind === "turn-status" && e.turnNo === 1)!;
    expect(end().gates?.find((g) => g.id === "design-review")?.state).toBe("running");
    expect(end().gatesSettledAt).toBeUndefined();
    release({ status: "ok", reviewId: "background-r1", findings: [], shots: 1 });
    await Promise.all([...mgr.designReviewTasks]);
    await until(() => !!end().gatesSettledAt, 15000);
    expect(end().gates?.find((g) => g.id === "design-review")?.state).toBe("passed");
    expect(mgr.store.events(pid).filter((e) => e.key === "design-review:1")).toHaveLength(1);
    expect(driver.turns).toHaveLength(1);
  }, 60000);

  it("后台补齐了预算内的页面，另有没定位的文件仍不能记整轮通过", async () => {
    mgr.setDesignPolishChecker(async (_root, _files, meta) => meta?.background ? polish : {
      ...polish, status: "skipped", fileResults: [
        { path: "apps/web/public/notes.js", status: "passed", scope: "sample", incomplete: true, targets: [{ appId: "heji-web", route: "/notes" }] },
        { path: "apps/web/public/other.js", status: "skipped", reason: "找不到页面", targets: [] },
      ],
    });
    const pid = await start();
    put("apps/web/public/notes.js", "// mixed coverage\n");
    put("apps/web/public/other.js", "// other\n");
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.key === "design-polish-bg:1"), 15000);
    await Promise.all([...mgr.designPolishBgTasks]);
    const events = mgr.store.events(pid);
    expect(events.find((e) => e.key === "design-polish-bg:1")?.text).toContain("1 个文件");
    expect(events.find((e) => e.kind === "turn-status" && e.turnNo === 1)?.gates?.find((g) => g.id === "design-polish")).toMatchObject({ state: "advisory" });
  }, 60000);

  it.each(["failed", "skipped", "no-shots"] as const)("后台补查 %s 不触发视觉评审", async (state) => {
    backgroundCheck({ ...polish, ...(state === "no-shots" ? { shots: [] } : { status: state }) });
    const pid = await start();
    put("apps/web/public/notes.js", "// background result\n");
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.key === "design-polish-bg:1"), 15000);
    await Promise.all([...mgr.designPolishBgTasks]);
    expect(inputs).toHaveLength(0);
    expect(mgr.store.events(pid).some((e) => e.key === "design-review:1")).toBe(false);
    expect(driver.turns).toHaveLength(1);
  }, 60000);

  it("截图检查通过后用同一批截图评审；重要 / 一般问题记一条、不续发，下一轮人发消息时提醒一次", async () => {
    next = { status: "ok", reviewId: "r1", shots: 1, findings: [f(), f({ severity: "minor", category: "spacing", where: "列表", message: "行距太挤" }), f({ severity: "suggestion", where: "底部", message: "可以更轻" })] };
    const pid = await start();
    put("apps/web/public/notes.js", "// b\n");
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.key === "design-review:1"), 15000);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(1);
    expect(inputs).toEqual([expect.objectContaining({ root: ws, shots: polish.shots, routes: ["/notes"], platformSessionId: pid, turnNo: 1, source: "turn-end" })]);
    const notice = mgr.store.events(pid).find((e) => e.key === "design-review:1")!.text!;
    expect(notice).toContain("2 条问题（重要 1 / 一般 1 / 另有建议 1；只提醒，不拦");
    expect(notice).toContain("顶部操作区");

    await send(pid, "review-turn-02", "继续");
    await until(() => driver.turns.length === 2);
    const p2 = driver.turns[1]!.args.prompt;
    expect(p2).toContain(designVisualReminderBlock([f(), f({ severity: "minor", category: "spacing", where: "列表", message: "行距太挤" })]));
    expect(p2).not.toContain("可以更轻");
    expect(p2.endsWith(`${USER_MESSAGE_MARK}继续`)).toBe(true);
    expect(mgr.store.events(pid).find((e) => e.key === "platform-design-review:2")?.injection?.label).toBe("视觉评审提醒");

    // 提醒过的不再重复
    finish(1);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    next = { status: "ok", reviewId: "r2", shots: 1, findings: [] };
    await send(pid, "review-turn-03", "好");
    await until(() => driver.turns.length === 3);
    expect(driver.turns[2]!.args.prompt).not.toContain("视觉评审");
  }, 60000);

  it("超出评审预算的截图记为待评，无新问题也不把部分评审标成通过", async () => {
    next = { status: "ok", reviewId: "r1", shots: 8, deferred: 4, findings: [] };
    const pid = await start();
    put("apps/web/public/notes.js", "// partial\n");
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.key === "design-review:1"), 15000);
    const events = mgr.store.events(pid);
    expect(events.find((e) => e.key === "design-review:1")?.text).toContain("4 张待评");
    expect(events.find((e) => e.kind === "turn-status" && e.turnNo === 1)?.gates?.find((g) => g.id === "design-review")).toMatchObject({ state: "advisory", summary: expect.stringContaining("4 张待评") });
  }, 60000);

  it("只提醒这次新发现的：已知问题只带一句数量；截图没变沿用上次结论时时间线不再记、也不提醒模型", async () => {
    // 这一页还有 2 个早就报过的已知问题（不在 findings 里），这次新发现 1 个、确认修好 1 个
    next = { status: "ok", reviewId: "r1", shots: 1, findings: [f({ regressed: true })], open: 3, resolved: 1 };
    const pid = await start();
    put("apps/web/public/notes.js", "// b\n");
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.key === "design-review:1"), 15000);
    const notice = mgr.store.events(pid).find((e) => e.key === "design-review:1")!.text!;
    expect(notice).toContain("新发现 1 条问题（重要 1；只提醒");
    expect(notice).toContain("修好后又出现");
    expect(notice).toContain("另有 2 个已知问题还没解决，确认修好 1 个");
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    const end1 = mgr.store.events(pid).find((e) => e.kind === "turn-status" && e.turnNo === 1);
    expect(end1?.gates?.find((g) => g.id === "design-review")).toMatchObject({ state: "advisory", summary: "新发现 1 条问题（重要 1，只提醒）" });

    // 下一轮只提醒那 1 条新发现；这一轮截图没变：沿用上次结论
    next = { status: "ok", reviewId: "r1", shots: 0, findings: [], open: 3, reused: true };
    await send(pid, "review-turn-02", "继续");
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.prompt).toContain(designVisualReminderBlock([f({ regressed: true })]));
    put("apps/web/public/notes.js", "// c\n");
    finish(1);
    await until(() => inputs.length === 2, 15000);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await until(() => mgr.store.events(pid).find((e) => e.kind === "turn-status" && e.turnNo === 2)?.gates?.find((g) => g.id === "design-review")?.state === "passed", 15000);
    expect(mgr.store.events(pid).some((e) => e.key === "design-review:2")).toBe(false);
    expect(mgr.store.events(pid).find((e) => e.kind === "turn-status" && e.turnNo === 2)?.gates?.find((g) => g.id === "design-review")?.summary).toBe("截图没变，沿用上次结论（3 个已知问题还没解决）");
    await send(pid, "review-turn-03", "好");
    await until(() => driver.turns.length === 3);
    expect(driver.turns[2]!.args.prompt).not.toContain("视觉评审");
  }, 60000);

  it("没有新问题记一条“没有发现新问题”；模型失败如实记没评成；没有截图或没有评审器就不跑", async () => {
    const pid = await start();
    put("apps/web/public/notes.js", "// b\n");
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.key === "design-review:1"), 15000);
    expect(mgr.store.events(pid).find((e) => e.key === "design-review:1")!.text).toBe("视觉评审：上一轮改到的页面没有发现新问题");

    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    next = { status: "failed", reason: "看图模型超时" };
    await send(pid, "review-turn-02", "再改");
    await until(() => driver.turns.length === 2);
    put("apps/web/public/notes.js", "// c\n");
    finish(1);
    await until(() => mgr.store.events(pid).some((e) => e.key === "design-review:2"), 15000);
    expect(mgr.store.events(pid).find((e) => e.key === "design-review:2")!.text).toContain("视觉评审没能完成（看图模型超时）");

    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    polish = { ...polish, shots: [] };
    await send(pid, "review-turn-03", "再改一次");
    await until(() => driver.turns.length === 3);
    put("apps/web/public/notes.js", "// d\n");
    finish(2);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(200);
    expect(inputs).toHaveLength(2);
    expect(mgr.store.events(pid).some((e) => e.key === "design-review:3")).toBe(false);
    expect(driver.turns).toHaveLength(3);
  }, 60000);
});
