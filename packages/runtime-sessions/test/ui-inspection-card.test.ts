/**
 * 界面体检状态卡（ui-inspection-card.ts + manager.syncInspectionCard）：
 * 平台看到技能脚本的三类工具事件（锁定清单 / 登记截图 / 生成报告），自己读运行目录画「已启动 / 进度 / 结果」卡，
 * 不靠模型转述。这里用技能的真实脚本产出运行目录，再把对应的工具事件灌进会话管理器。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLATFORM_SKILLS_ROOT } from "../src/platform-skills.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { confirmScopeRules, doneCard, inspectionText, inspectionTrigger, inspectionUpdates, outputPath, progressCard, resultOf, scopeCardFromMenu, startedCard, submitScopeSelection } from "../src/ui-inspection-card.js";
import { FakeDriver, tick, until } from "./fake-driver.js";

const SKILL = join(PLATFORM_SKILLS_ROOT, "ui-design-refinement");
const RUN = "ui-20261204-1100-card";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("inspectionTrigger / outputPath", () => {
  const cmd = (rest: string) => JSON.stringify({ command: `node /Users/u/.pi-agent-gui/slots/green/skills/platform/ui-design-refinement/scripts/${rest}` });
  const lockedOut = JSON.stringify({ locked: `/data/runs/${RUN}/inspection-plan.json`, sha256: "a".repeat(64) });
  it("recognises only the three steps of the inspection flow", () => {
    expect(inspectionTrigger(cmd(`inspection-plan.mjs --run ${RUN} --lock`), lockedOut)).toEqual({ kind: "lock", runId: RUN });
    expect(inspectionTrigger(cmd(`record-capture.mjs --run ${RUN} --phase before --route /`))).toEqual({ kind: "capture", runId: RUN });
    expect(inspectionTrigger(cmd(`generate-report.mjs --run ${RUN}`))).toEqual({ kind: "report", runId: RUN });
    expect(inspectionTrigger(cmd(`inspection-plan.mjs --run ${RUN} --app heji-web --routes '["/"]'`))).toEqual({ kind: "menu", runId: RUN });   // 只列维度：卡片内容读脚本写的文件
    expect(inspectionTrigger(cmd(`record-capture.mjs --run ${RUN} --list`))).toBeUndefined();
    expect(inspectionTrigger(cmd(`record-capture.mjs --run ${RUN} --shots --phase before`))).toBeUndefined();
    expect(inspectionTrigger(cmd("snapshot.mjs --workspace ."))).toBeUndefined();
  });
  it("works when the command hides the path and run id behind shell variables: the run id comes from the script output", () => {
    const vars = (rest: string) => JSON.stringify({ command: `K=/Users/u/.pi-agent-gui/slots/blue/skills/platform/ui-design-refinement/scripts; RUN=${RUN}; node $K/${rest}` });
    expect(inspectionTrigger(vars("inspection-plan.mjs --run $RUN --lock"), lockedOut)).toEqual({ kind: "lock", runId: RUN });
    // 输出被重定向 / 截断时拿不到 run 编号：仍是锁定节点，卡片改从旁路记录里找
    expect(inspectionTrigger(vars("inspection-plan.mjs --run $RUN --lock > /tmp/x.json"), "")).toEqual({ kind: "lock" });
    // 列维度（输出里有 needSelection）→ 体检范围卡片；确认规范适用性 → 同一张卡进入第二步；只列维度但没有输出 → 不出卡
    const menuOut = JSON.stringify({ needSelection: true, runId: RUN, runDir: `/data/runs/${RUN}`, dimensions: {} });
    expect(inspectionTrigger(cmd(`inspection-plan.mjs --run ${RUN} --app heji-web --routes '["/"]'`), menuOut)).toEqual({ kind: "menu", runId: RUN });
    // 卡片内容读脚本写下的文件，不靠输出：输出被截断 / 转义 / 为空，只列维度的命令也照样是「列维度」节点；--select / --help 不是
    expect(inspectionTrigger(cmd(`inspection-plan.mjs --run ${RUN} --app heji-web --routes '["/"]'`), "")).toEqual({ kind: "menu", runId: RUN });
    expect(inspectionTrigger(cmd("inspection-plan.mjs --help"))).toBeUndefined();
    expect(inspectionTrigger(cmd(`inspection-plan.mjs --run ${RUN} --app heji-web --routes '["/"]' --select '{}'`), menuOut)).toBeUndefined();
    expect(inspectionTrigger(cmd(`inspection-plan.mjs --run ${RUN} --confirm-rules '{}'`), JSON.stringify({ confirmed: true, runId: RUN }))).toEqual({ kind: "rules", runId: RUN });
    expect(inspectionTrigger(vars("record-capture.mjs --run $RUN --phase before"), JSON.stringify({ runId: RUN, recorded: {} }, null, 2))).toEqual({ kind: "capture", runId: RUN });
    expect(inspectionTrigger(vars("record-capture.mjs --run $RUN --phase before"), "{}")).toEqual({ kind: "capture", runId: undefined });
    expect(inspectionTrigger(vars("generate-report.mjs --run $RUN"), JSON.stringify({ runId: RUN, reportJson: "/w/report.json" }, null, 2))).toEqual({ kind: "report", runId: RUN });
  });
  it("reads a path field from plain or re-escaped script output", () => {
    expect(outputPath('{"locked":"/a/b/inspection-plan.json","sha256":"x"}', "locked")).toBe("/a/b/inspection-plan.json");
    expect(outputPath('{\\"locked\\":\\"/a/b/inspection-plan.json\\"}', "locked")).toBe("/a/b/inspection-plan.json");
    expect(outputPath("nothing here", "locked")).toBeUndefined();
    expect(outputPath(undefined, "locked")).toBeUndefined();
  });
});

describe("inspection card from a real run directory + manager", () => {
  let dir: string, repo: string, runs: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  // 用户勾选：手机 + PC、浅色 + 夜间、全部 10 种状态 = 40 个场景
  const ALL_STATES = '{"viewports":["phone","pc"],"themes":["light","dark"],"states":["initial","scrolled","keyboard","overlay-open","overlay-closed","component-hidden","navigation-return","loading","empty","error"]}';
  // 平台在用户于卡片上提交 / 确认后写进运行目录的两份文件（这里代替平台写）
  const ALL_USER = { routes: ["/"], viewports: ["390x844", "1280x800"], themes: ["light", "dark"], states: ["initial", "scrolled", "keyboard", "overlay-open", "overlay-closed", "component-hidden", "navigation-return", "loading", "empty", "error"] };
  const userSubmits = (run: string, sel: object) => writeFileSync(join(runs, run, "user-selection.json"), JSON.stringify(sel));
  const userConfirms = (run: string) => {
    const out = node("inspection-plan.mjs", ["--run", run, "--confirm-rules", "{}"]);
    expect(out.status, out.stderr).toBe(0);
    writeFileSync(join(runs, run, "user-rules-confirmed.json"), JSON.stringify({ rulesDigest: JSON.parse(out.stdout).rulesDigest }));
  };
  const node = (file: string, args: string[]) => spawnSync("node", [join(SKILL, "scripts", file), ...args, "--runs-dir", runs], { cwd: repo, encoding: "utf8" });
  const shot = (name: string, viewport: string, theme: string, receipt: string, state = "initial") => {
    const f = join(repo, ".platform-browser", name); writeFileSync(f, PNG); // 截图在工作目录内（和真实平台浏览器一样放 .platform-browser/，不入库）：卡片里才有可点开的相对路径
    const r = node("record-capture.mjs", ["--run", RUN, "--phase", "before", "--route", "/", "--viewport", viewport, "--theme", theme, "--state", state, "--receipt", receipt, "--path", f]);
    expect(r.status, r.stderr).toBe(0);
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ui-card-")); repo = join(dir, "repo"); runs = join(dir, "runs"); mkdirSync(repo); mkdirSync(runs);
    const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8" });
    git("init", "-q"); writeFileSync(join(repo, "a.txt"), "x"); git("add", "."); git("commit", "-qm", "init");
    mkdirSync(join(repo, ".platform-browser")); writeFileSync(join(repo, ".git", "info", "exclude"), ".platform-browser/\n.ui-refinement-runs/\n");
    ws = repo;
    expect(node("snapshot.mjs", ["--workspace", repo, "--run", RUN]).status).toBe(0);
    userSubmits(RUN, ALL_USER);
    expect(node("inspection-plan.mjs", ["--run", RUN, "--app", "heji-web", "--routes", '["/"]', "--select", ALL_STATES]).status).toBe(0);
    userConfirms(RUN);
    driver = new FakeDriver("codex");
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true, platformSkills: { switchesFile: join(dir, "switches.json") } });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });

  it("builds started / progress / result data from the plan, capture registry and report", () => {
    const lock = node("inspection-plan.mjs", ["--run", RUN, "--lock"]);
    expect(lock.status, lock.stderr).toBe(0);
    const runDir = join(runs, RUN);
    const card = startedCard(runDir)!;
    expect(card).toMatchObject({ runId: RUN, phase: "running", appId: "heji-web", routes: ["/"], captured: 0 });
    expect(card.scenarios).toBe(40); expect(card.rules).toBe(25); expect(card.planSha).toBe(JSON.parse(lock.stdout).sha256);
    expect(inspectionText(card)).toContain("界面体检");
    // 检查矩阵：计划里的全部场景，起步都是「未查」；规范 25 条都是「待核对」
    expect(card.scenes).toHaveLength(40);
    expect(card.scenes.every((x) => x.s === "todo" && !x.shot)).toBe(true);
    expect(card.scenes.find((x) => x.viewport === "1280x800" && x.theme === "dark" && x.state === "error")).toBeDefined();
    expect(card.ruleItems).toHaveLength(25);
    expect(card.ruleItems.every((r) => r.s === "todo")).toBe(true);
    expect(card.ruleItems.find((r) => r.id === "PB-001")!.title).toContain("清晰");

    expect(progressCard(card)).toBeUndefined();
    shot("a.png", "390x844", "light", "r-1");
    const p1 = progressCard(card)!; expect(p1.captured).toBe(1);
    // 已拍的格子变成 shot，并带工作目录内的截图路径，其余不动
    expect(p1.scenes.filter((x) => x.s === "shot")).toEqual([{ route: "/", viewport: "390x844", theme: "light", state: "initial", s: "shot", shot: ".platform-browser/a.png" }]);
    expect(progressCard(p1)).toBeUndefined();
    shot("b.png", "1280x800", "dark", "r-2");
    // 非适用场景 / 计划外的截图不计入进度
    shot("c.png", "320x844", "light", "r-3");
    expect(progressCard(p1)!.captured).toBe(2);

    const plan = JSON.parse(readFileSync(join(runDir, "inspection-plan.json"), "utf8")).plan;
    // 勾选之后必须全部检完：报告里不再有 not_run；除第一格通过外，其余记为失败（夹具，只验证卡片取数）
    const usabilityChecks = plan.scenarios.filter((s: { applicable: boolean }) => s.applicable).map((s: { route: string; viewport: string; theme: string; state: string }) => {
      const ok = s.state === "initial" && s.viewport === "390x844" && s.theme === "light";
      return { route: s.route, viewport: s.viewport, theme: s.theme, state: s.state,
        automatic: { status: ok ? "passed" : "failed", detail: "x" }, visual: ok ? { status: "passed", detail: "ok", receiptId: "r-1" } : { status: "failed", detail: "x" } };
    });
    writeFileSync(join(runDir, "report.draft.json"), JSON.stringify({
      appId: "heji-web", mode: "review", status: "completed", verification: "failed", inspection: "browser", summary: "s",
      ruleChecks: plan.rules.map((r: { id: string; applicable: boolean; reason: string }) => r.applicable ? { id: r.id, status: "failed", detail: "夹具", evidence: ["receipt:r-1"] } : { id: r.id, status: "not_applicable", detail: r.reason }),
      exemptionProofs: [], usabilityChecks,
      findings: [{ id: "F1", severity: "Major", dimension: "visual", location: "顶栏", impact: "夜间对比偏弱", evidence: ["receipt:r-1"], recommendation: "调深" }]
    }));
    const gen = node("generate-report.mjs", ["--run", RUN]);
    expect(gen.status, gen.stderr).toBe(0);
    const out = JSON.parse(gen.stdout) as { reportJson: string };
    const result = resultOf(out.reportJson, repo)!;
    expect(result).toMatchObject({ mode: "review", verdict: "failed", scenesPassed: 1, scenesFailed: 39, scenesTotal: 40, rulesPassed: 0, rulesFailed: 25 });
    expect(result.findings).toEqual({ Critical: 0, Major: 1, Minor: 0, Suggestion: 0 });
    expect(result.top[0]).toMatchObject({ id: "F1", location: "顶栏" });
    expect(result.unverifiedStates).toContain("keyboard");
    expect(result.reportPath).toBe(`.ui-refinement-runs/${RUN}/report.html`);
    // 定格：同一张卡变成结果，矩阵按报告逐格填色（自动断言 + 截图都通过才是 passed），规范按 ruleChecks 填色
    const done = doneCard(p1, out.reportJson, repo)!;
    expect(done.phase).toBe("done"); expect(done.result!.verdict).toBe("failed");
    const cell = (v: string, t: string, st = "initial") => done.scenes.find((x) => x.viewport === v && x.theme === t && x.state === st)!;
    expect(cell("390x844", "light").s).toBe("passed");
    expect(cell("1280x800", "dark").s).toBe("failed");
    expect(cell("1280x800", "light", "keyboard").s).toBe("failed");
    expect(done.ruleItems.every((r) => r.s === "failed")).toBe(true);
    expect(done.captured).toBe(40); // 报告里逐格都有结果；计划外尺寸（320）的截图不在矩阵里
    expect(doneCard(p1, join(runDir, "nope.json"), repo)).toBeUndefined();
    expect(resultOf(join(runDir, "nope.json"))).toBeUndefined();
  });

  it("keeps one card per inspection: started → progress → result, all updating the same event in place", async () => {
    const pid = (await mgr.create({ idempotencyKey: `card-${Math.random().toString(36).slice(2, 8)}`, runtimeKind: "codex", workspace: ws, title: "t", prompt: "帮我体检一下设置页面", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "test")).session.platformSessionId;
    await until(() => driver.turns.length === 1);
    const sink = driver.turns[0]!.sink;
    const DEPLOYED = "/Users/u/.pi-agent-gui/slots/green/skills/platform/ui-design-refinement";
    const tool = (n: number, rest: string, output: string) => sink.event({ key: `tool-${n}`, kind: "tool", tool: { name: "bash", input: JSON.stringify({ command: `node ${DEPLOYED}/scripts/${rest}` }), output, status: "completed", exitCode: 0 }, source: "stream", parserVersion: "t", availability: "recorded" });
    const cards = () => mgr.store.events(pid).filter((e) => e.inspection);

    // 命令没跑完（非 completed）与锁定前的事件都不出卡
    sink.event({ key: "tool-0", kind: "tool", tool: { name: "bash", input: JSON.stringify({ command: `node ${DEPLOYED}/scripts/inspection-plan.mjs --run ${RUN} --lock` }), status: "inProgress" }, source: "stream", parserVersion: "t", availability: "recorded" });
    tool(1, `record-capture.mjs --run ${RUN} --phase before`, "{}");
    expect(cards()).toHaveLength(0);

    const lock = node("inspection-plan.mjs", ["--run", RUN, "--lock"]);
    // 命令里用 shell 变量（真实会话里常见）：既没有完整脚本路径也没有字面 run 编号，仍要出卡
    sink.event({ key: "tool-2", kind: "tool", tool: { name: "bash", input: JSON.stringify({ command: `K=${DEPLOYED}/scripts; RUN=${RUN}; node $K/inspection-plan.mjs --run $RUN --lock` }), output: lock.stdout, status: "completed", exitCode: 0 }, source: "stream", parserVersion: "t", availability: "recorded" });
    await until(() => cards().length === 1);
    const started = cards()[0]!;
    expect(started.key).toBe(`ui-inspection:${RUN}`);
    expect(started.kind).toBe("notice"); expect(started.source).toBe("platform");
    expect(started.inspection).toMatchObject({ phase: "running", captured: 0, scenarios: 40 });
    expect(started.text).toContain("界面体检");

    shot("a.png", "390x844", "light", "r-1");
    sink.event({ key: "tool-3", kind: "tool", tool: { name: "bash", input: JSON.stringify({ command: `K=${DEPLOYED}/scripts; node $K/record-capture.mjs --run $RUN --phase before --route /` }), output: JSON.stringify({ runId: RUN, recorded: {}, total: 1 }, null, 2), status: "completed", exitCode: 0 }, source: "stream", parserVersion: "t", availability: "recorded" });
    await until(() => cards()[0]!.inspection!.captured === 1);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.seq).toBe(started.seq);

    const plan = JSON.parse(readFileSync(join(runs, RUN, "inspection-plan.json"), "utf8")).plan;
    writeFileSync(join(runs, RUN, "report.draft.json"), JSON.stringify({
      appId: "heji-web", mode: "review", status: "completed", verification: "failed", inspection: "browser", summary: "s", findings: [], exemptionProofs: [],
      ruleChecks: plan.rules.map((r: { id: string; applicable: boolean; reason: string }) => r.applicable ? { id: r.id, status: "failed", detail: "夹具", evidence: ["receipt:r-1"] } : { id: r.id, status: "not_applicable", detail: r.reason }),
      usabilityChecks: plan.scenarios.filter((s: { applicable: boolean }) => s.applicable).map((s: { route: string; viewport: string; theme: string; state: string }) => ({ route: s.route, viewport: s.viewport, theme: s.theme, state: s.state, automatic: { status: "failed", detail: "x" }, visual: { status: "failed", detail: "x" } }))
    }));
    const gen = node("generate-report.mjs", ["--run", RUN]);
    expect(gen.status, gen.stderr).toBe(0);
    sink.event({ key: "tool-4", kind: "tool", tool: { name: "bash", input: JSON.stringify({ command: `K=${DEPLOYED}/scripts; node $K/generate-report.mjs --run $RUN` }), output: "The tool's output was truncated due to being too long. You can find the full output in a file at file:///x/out.txt", status: "completed", exitCode: 0 }, source: "stream", parserVersion: "t", availability: "recorded" });
    await until(() => cards()[0]!.inspection!.phase === "done");
    expect(cards()).toHaveLength(1);
    const done = cards()[0]!;
    expect(done.key).toBe(`ui-inspection:${RUN}`); expect(done.seq).toBe(started.seq);
    expect(done.inspection).toMatchObject({ phase: "done", captured: 40, result: { verdict: "failed", scenesTotal: 40 } });
    expect(done.text).toContain("未通过");
    // A reconnect must recover the result even when the report tool event was
    // missed, without rewriting the event log or exposing the internal runDir.
    const stale = { ...done, inspection: { ...started.inspection!, captured: 0 } };
    const recovered = inspectionUpdates([stale], mgr.store.binding(pid)!)[0]!;
    expect(recovered.inspection).toMatchObject({ phase: 'done', captured: 40, result: { verdict: 'failed' } });
    expect(recovered.inspection?.runDir).toBeUndefined();
    expect(recovered.inspection?.scenes).toEqual(done.inspection?.scenes);
    expect(recovered.inspection?.ruleItems).toEqual(done.inspection?.ruleItems);
    const legacy = { ...done, inspection: { ...done.inspection!, scenes: undefined, ruleItems: undefined } };
    expect(inspectionUpdates([legacy as unknown as typeof done], mgr.store.binding(pid)!)[0]?.inspection?.scenes).toEqual(done.inspection?.scenes);
    expect(stale.inspection.phase).toBe('running');
    const noReport = { ...stale, inspection: { ...stale.inspection, runDir: undefined } };
    const binding = mgr.store.binding(pid)!;
    const stopped = inspectionUpdates([noReport], { ...binding, turns: binding.turns.map(t => ({ ...t, status: 'completed' })) })[0]!;
    expect(stopped.inspection?.result).toMatchObject({ verdict: 'partial', scenesPassed: 0, rulesPassed: 0, stopReason: expect.stringContaining('未生成示例报告') });
  });

  it("builds the card from the lock record when the lock output was redirected, and supersedes the unfinished card of an abandoned run", async () => {
    const pid = (await mgr.create({ idempotencyKey: `card-${Math.random().toString(36).slice(2, 8)}`, runtimeKind: "codex", workspace: ws, title: "t", prompt: "帮我体检一下设置页面", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "test")).session.platformSessionId;
    await until(() => driver.turns.length === 1);
    const sink = driver.turns[0]!.sink;
    const DEPLOYED = "/Users/u/.pi-agent-gui/slots/green/skills/platform/ui-design-refinement";
    const lockEvent = (key: string, command: string, output: string) => sink.event({ key, kind: "tool", tool: { name: "bash", input: JSON.stringify({ command }), output, status: "completed", exitCode: 0 }, source: "stream", parserVersion: "t", availability: "recorded" });
    const cards = () => mgr.store.events(pid).filter((e) => e.inspection);

    // 第一轮：正常锁定，卡片进行中
    const lock1 = node("inspection-plan.mjs", ["--run", RUN, "--lock"]);
    expect(lock1.status, lock1.stderr).toBe(0);
    lockEvent("tool-1", `node ${DEPLOYED}/scripts/inspection-plan.mjs --run ${RUN} --lock`, lock1.stdout);
    await until(() => cards().length === 1);
    expect(cards()[0]!.inspection!.phase).toBe("running");

    // 第二轮（废弃重来）：锁定命令的输出被重定向到文件，命令里也没有字面 run 编号
    const RUN2 = "ui-20261204-1100-bbbb";
    expect(node("snapshot.mjs", ["--workspace", repo, "--run", RUN2]).status).toBe(0);
    userSubmits(RUN2, ALL_USER);
    expect(node("inspection-plan.mjs", ["--run", RUN2, "--app", "heji-web", "--routes", '["/"]', "--select", ALL_STATES]).status).toBe(0);
    userConfirms(RUN2);
    const lock2 = node("inspection-plan.mjs", ["--run", RUN2, "--lock"]);
    expect(lock2.status, lock2.stderr).toBe(0);
    lockEvent("tool-2", `K=${DEPLOYED}/scripts; RUN=${RUN2}; node $K/inspection-plan.mjs --run $RUN --lock > /tmp/lock-out.json`, "");
    await until(() => cards().length === 2);
    const byRun = (id: string) => cards().find((e) => e.inspection!.runId === id)!.inspection!;
    expect(byRun(RUN2)).toMatchObject({ phase: "running", scenarios: 40, planSha: JSON.parse(lock2.stdout).sha256 });
    // 上一轮没出结果的卡被定格，不再挂在「进行中、0 / 40」
    expect(byRun(RUN)).toMatchObject({ phase: "done", result: { verdict: "partial", stopReason: expect.stringContaining(RUN2) } });
    // 同一条锁定记录不会重复建卡
    lockEvent("tool-3", `K=${DEPLOYED}/scripts; node $K/inspection-plan.mjs --run $RUN --lock | head -c 100`, "");
    await tick(35);
    expect(cards()).toHaveLength(2);
  });

  it("scope card: menu → user picks on the card → rules → user confirms → lock turns the same card into the progress card; the scripts only accept what the user submitted", async () => {
    const pid = (await mgr.create({ idempotencyKey: `card-${Math.random().toString(36).slice(2, 8)}`, runtimeKind: "codex", workspace: ws, title: "t", prompt: "帮我体检一下设置页面", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "test")).session.platformSessionId;
    await until(() => driver.turns.length === 1);
    const sink = driver.turns[0]!.sink;
    const DEPLOYED = "/Users/u/.pi-agent-gui/slots/green/skills/platform/ui-design-refinement";
    const toolEvent = (key: string, command: string, output: string) => sink.event({ key, kind: "tool", tool: { name: "bash", input: JSON.stringify({ command: `node ${DEPLOYED}/scripts/${command}` }), output, status: "completed", exitCode: 0 }, source: "stream", parserVersion: "t", availability: "recorded" });
    const cards = () => mgr.store.events(pid).filter((e) => e.inspection);
    const RUN3 = "ui-20261204-1200-cccc";
    // 全新一轮：快照 → 只列维度
    expect(node("snapshot.mjs", ["--workspace", repo, "--run", RUN3]).status).toBe(0);
    const menu = node("inspection-plan.mjs", ["--run", RUN3, "--app", "heji-web", "--routes", '["/"]']);
    expect(menu.status, menu.stderr).toBe(0);
    toolEvent("tool-1", `inspection-plan.mjs --run ${RUN3} --app heji-web --routes '["/"]'`, menu.stdout);
    await until(() => cards().some((e) => e.inspection!.runId === RUN3));
    const scoping = () => cards().find((e) => e.inspection!.runId === RUN3)!;
    expect(scoping().key).toBe(`ui-inspection:${RUN3}`);
    expect(scoping().inspection).toMatchObject({ phase: "scoping", appId: "heji-web", routes: ["/"], scope: { step: "select", menu: { themes: ["light", "dark"] } } });
    expect(scoping().inspection!.scope!.menu.states.find((x) => x.id === "initial")).toEqual({ id: "initial", required: true });
    expect(scoping().inspection!.runDir).toBeDefined();   // 服务端留着；发给客户端时会被去掉
    expect(scoping().text).toContain("等你勾选体检范围");
    // 上一轮的卡（RUN，勾选前还没锁定的 running 卡）被取代
    // 脚本此时拒绝：用户还没在卡片上提交
    expect(node("inspection-plan.mjs", ["--run", RUN3, "--app", "heji-web", "--routes", '["/"]', "--select", '{"viewports":["phone"],"themes":["light"],"states":["initial"]}']).stderr).toContain("还没有用户");

    // 用户提交勾选：不合法的被拒绝；合法的写下 user-selection.json，卡进入 selected，返回要发给模型的话
    await expect(mgr.inspectionScopeAction(pid, scoping().key, { action: "select", selection: { routes: ["/"], viewports: ["390x844"], themes: ["light"], states: ["keyboard"] } })).rejects.toThrow(/无法检|不在可选范围|首屏必选/);
    await expect(mgr.inspectionScopeAction(pid, scoping().key, { action: "select", selection: { routes: ["/"], viewports: ["320x844"], themes: ["light"], states: ["initial"] } })).rejects.toThrow(/不在可选范围/);
    await expect(mgr.inspectionScopeAction(pid, scoping().key, { action: "select", selection: { routes: ["/"], viewports: ["390x844"], themes: ["light"], states: ["scrolled"] } })).rejects.toThrow(/首屏必选/);
    const picked = await mgr.inspectionScopeAction(pid, scoping().key, { action: "select", selection: { routes: ["/"], viewports: ["390x844", "1280x800"], themes: ["light"], states: ["initial", "scrolled"] } });
    expect(picked.card.scope).toMatchObject({ step: "selected", selection: { viewports: ["390x844", "1280x800"], themes: ["light"], states: ["initial", "scrolled"] } });
    expect(picked.message).toContain("共 4 个场景"); expect(picked.message).toContain("user-selection.json"); expect(picked.message).not.toContain("--select '");   // 消息是人话，参数在平台记录的文件里
    const recorded = JSON.parse(readFileSync(join(runs, RUN3, "user-selection.json"), "utf8"));
    expect(recorded.cli).toEqual({ routes: ["/"], select: { viewports: ["phone", "pc"], themes: ["light"], states: ["initial", "scrolled"] } });
    expect(scoping().inspection!.scope!.step).toBe("selected");
    await expect(mgr.inspectionScopeAction(pid, scoping().key, { action: "select", selection: { routes: ["/"], viewports: ["390x844"], themes: ["light"], states: ["initial"] } })).rejects.toThrow(/不在等你勾选/);
    // 模型改动勾选 → 脚本拒绝；原样使用 → 通过
    const bad = node("inspection-plan.mjs", ["--run", RUN3, "--app", "heji-web", "--routes", '["/"]', "--select", '{"viewports":["phone"],"themes":["light"],"states":["initial"]}']);
    expect(bad.stderr).toContain("不一致");
    const ok = node("inspection-plan.mjs", ["--run", RUN3, "--app", "heji-web", "--routes", '["/"]', "--select", '{"viewports":["phone","pc"],"themes":["light"],"states":["initial","scrolled"]}']);
    expect(ok.status, ok.stderr).toBe(0);

    // --confirm-rules：卡片进入第二步，列出规范适用性（只勾首屏 + 滚动，所以检查别的状态的规范自动不适用）
    const rules = node("inspection-plan.mjs", ["--run", RUN3, "--confirm-rules", "{}"]);
    expect(rules.status, rules.stderr).toBe(0);
    toolEvent("tool-2", `inspection-plan.mjs --run ${RUN3} --confirm-rules '{}'`, rules.stdout);
    await until(() => scoping().inspection!.scope!.step === "rules");
    const rulesCard = scoping().inspection!.scope!;
    expect(rulesCard.rules).toHaveLength(25);
    expect(rulesCard.rules!.find((r) => r.id === "PB-014")).toMatchObject({ applicable: false, auto: true });
    expect(rulesCard.rulesDigest).toBe(JSON.parse(rules.stdout).rulesDigest);
    // 用户还没确认，--lock 被拒；确认指纹对不上被拒；确认后通过
    expect(node("inspection-plan.mjs", ["--run", RUN3, "--lock"]).stderr).toContain("用户还没有");
    await expect(mgr.inspectionScopeAction(pid, scoping().key, { action: "confirm-rules", rulesDigest: "0".repeat(64) })).rejects.toThrow(/已经更新/);
    const confirmed = await mgr.inspectionScopeAction(pid, scoping().key, { action: "confirm-rules", rulesDigest: rulesCard.rulesDigest });
    expect(confirmed.card.scope!.step).toBe("ready");
    expect(confirmed.message).toContain("--lock");
    const lock = node("inspection-plan.mjs", ["--run", RUN3, "--lock"]);
    expect(lock.status, lock.stderr).toBe(0);
    toolEvent("tool-3", `inspection-plan.mjs --run ${RUN3} --lock`, lock.stdout);
    // 同一张卡变成进行中的进度卡（key 不变、勾选阶段的字段不再带）
    await until(() => scoping().inspection!.phase === "running");
    expect(scoping().key).toBe(`ui-inspection:${RUN3}`);
    expect(scoping().inspection!.scope).toBeUndefined();
    expect(scoping().inspection!.scenarios).toBe(4); expect(scoping().inspection!.rules).toBe(21);   // 适用规范数：25 条里检查「没勾选的状态」的 4 条自动不适用
  });

  /** 各运行时落到平台上的工具事件长得不一样：Claude / Pi 的输入是 JSON，Codex 是 `/bin/zsh -lc "…"` 原始命令且输出被再转义，
   * Qoder / Antigravity 是裸命令，Antigravity 还会把长输出截断成一句话。卡片必须在这些形态下都建得出来、都能往下走。 */
  it("scope card works with every runtime's tool-event shape (JSON input, shell-wrapped input with escaped output, bare command with truncated output)", async () => {
    const pid = (await mgr.create({ idempotencyKey: `card-${Math.random().toString(36).slice(2, 8)}`, runtimeKind: "codex", workspace: ws, title: "t", prompt: "帮我体检一下设置页面", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "test")).session.platformSessionId;
    await until(() => driver.turns.length === 1);
    const sink = driver.turns[0]!.sink;
    const DEPLOYED = "/Users/u/.pi-agent-gui/slots/green/skills/platform/ui-design-refinement";
    const TRUNCATED = "The tool's output was truncated due to being too long. You can find the full output in a file at file:///Users/u/.gemini/antigravity-cli/out.txt";
    const shapes: Array<{ name: string; input: (cmd: string) => string; output: (raw: string) => string }> = [
      { name: "claude-code / pi", input: (cmd) => JSON.stringify({ command: cmd }), output: (raw) => raw },
      { name: "codex", input: (cmd) => `/bin/zsh -lc "${cmd.replace(/"/g, '\\"')}"`, output: (raw) => raw.replace(/"/g, '\\"') },
      { name: "qodercn", input: (cmd) => cmd, output: (raw) => raw },
      { name: "antigravity", input: (cmd) => cmd, output: () => TRUNCATED }
    ];
    const cards = () => mgr.store.events(pid).filter((e) => e.inspection);
    for (const [i, shape] of shapes.entries()) {
      const run = `ui-20261204-13${String(i).padStart(2, "0")}-sh${i}a`;
      const emit = (key: string, args: string, raw: string) => sink.event({ key: `${run}-${key}`, kind: "tool", tool: { name: "bash", input: shape.input(`node ${DEPLOYED}/scripts/inspection-plan.mjs --run ${run} ${args}`), output: shape.output(raw), status: "completed", exitCode: 0 }, source: "stream", parserVersion: "t", availability: "recorded" });
      const card = () => cards().find((e) => e.inspection!.runId === run)?.inspection;
      expect(node("snapshot.mjs", ["--workspace", repo, "--run", run]).status, shape.name).toBe(0);
      // 1. 列维度 → 范围卡片
      const menu = node("inspection-plan.mjs", ["--run", run, "--app", "heji-web", "--routes", '["/"]']);
      expect(menu.status, menu.stderr).toBe(0);
      emit("menu", `--app heji-web --routes '["/"]'`, menu.stdout);
      await until(() => card()?.phase === "scoping").catch((e) => { throw new Error(`${shape.name}: 列维度后没有出现范围卡片（${e.message}）`); });
      expect(card()!.scope!.step, shape.name).toBe("select");
      // 2. 用户提交 → 脚本按用户提交的生成草稿
      const picked = await mgr.inspectionScopeAction(pid, `ui-inspection:${run}`, { action: "select", selection: { routes: ["/"], viewports: ["390x844"], themes: ["light"], states: ["initial"] } });
      expect(picked.card.scope!.step).toBe("selected");
      const cli = JSON.parse(readFileSync(join(runs, run, "user-selection.json"), "utf8")).cli;
      const sel = node("inspection-plan.mjs", ["--run", run, "--app", "heji-web", "--routes", JSON.stringify(cli.routes), "--select", JSON.stringify(cli.select)]);
      expect(sel.status, sel.stderr).toBe(0);
      // 3. 确认规范适用性 → 同一张卡进入第二步
      const rules = node("inspection-plan.mjs", ["--run", run, "--confirm-rules", "{}"]);
      expect(rules.status, rules.stderr).toBe(0);
      emit("rules", `--confirm-rules '{}'`, rules.stdout);
      await until(() => card()?.scope?.step === "rules").catch((e) => { throw new Error(`${shape.name}: 确认规范适用性命令后卡片没有进入第二步（${e.message}）`); });
      expect(card()!.scope!.rules, shape.name).toHaveLength(25);
      // 4. 用户确认 → 锁定（输出同样被截断 / 转义）→ 同一张卡变成进度卡
      await mgr.inspectionScopeAction(pid, `ui-inspection:${run}`, { action: "confirm-rules", rulesDigest: card()!.scope!.rulesDigest });
      const lock = node("inspection-plan.mjs", ["--run", run, "--lock"]);
      expect(lock.status, lock.stderr).toBe(0);
      emit("lock", "--lock", lock.stdout);
      await until(() => card()?.phase === "running").catch((e) => { throw new Error(`${shape.name}: 锁定后卡片没有变成进度卡（${e.message}）`); });
      expect(card()!.scenarios, shape.name).toBe(1);
    }
  });
});

describe("scope card: run directory problems are explained", () => {
  const menu = (runDir: string) => JSON.stringify({ needSelection: true, runId: "ui-20261204-1400-gone", runDir, appId: "heji-web", requestedRoutes: ["/"],
    dimensions: { viewports: [{ id: "390x844", label: "手机" }], themes: ["light"], states: [{ id: "initial", required: true }], unavailable: [] } });
  const pick = { routes: ["/"], viewports: ["390x844"], themes: ["light"], states: ["initial"] };
  it("a run directory that vanished (a runtime's temporary sandbox was cleaned up) tells the user to restart the inspection instead of a bare failure", () => {
    const card = scopeCardFromMenu(menu("/private/tmp/prt-gone/runtime/home/.pi-agent-gui/data/ui-refinement/runs/ui-20261204-1400-gone"))!;
    expect(card.phase).toBe("scoping");
    expect(() => submitScopeSelection(card, pick, "/work")).toThrow(/运行目录已经不在了.*重新发起/);
    const rules = { ...card, scope: { ...card.scope!, step: "rules" as const, rulesDigest: "a".repeat(64) } };
    expect(() => confirmScopeRules(rules, "a".repeat(64), "/work")).toThrow(/运行目录已经不在了/);
  });
  it("a run directory that belongs to another workspace is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-foreign-"));
    try {
      const runDir = join(dir, "ui-20261204-1400-gone"); mkdirSync(runDir);
      writeFileSync(join(runDir, "snapshot.json"), JSON.stringify({ runId: "ui-20261204-1400-gone", repoRoot: "/somewhere/else" }));
      const card = scopeCardFromMenu(menu(runDir))!;
      expect(() => submitScopeSelection(card, pick, "/work")).toThrow(/不属于这个会话的工作区/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("inspection text: a delivered report is not the same as a passing app", () => {
  const result = (verdict: "passed" | "failed" | "partial") => ({ mode: "review", verdict, findings: { Critical: 0, Major: 1, Minor: 0, Suggestion: 0 }, top: [], rulesPassed: 20, rulesFailed: 5, rulesTotal: 25, scenesPassed: 30, scenesFailed: 10, scenesTotal: 40, unverifiedStates: [] });
  const card = (verdict: "passed" | "failed" | "partial") => ({ phase: "done", routes: ["/"], excluded: [], rules: 25, scenarios: 40, captured: 40, result: result(verdict) }) as never;
  it("says the report is delivered first, then the app's own conclusion", () => {
    expect(inspectionText(card("failed"))).toContain("报告已交付，应用结论：未通过");
    expect(inspectionText(card("passed"))).toContain("报告已交付，应用结论：通过");
    expect(inspectionText(card("partial"))).toContain("报告已交付，应用结论：部分未验证");
  });
});
