/**
 * 「界面打磨」轻量交付检查（ui-report-check.ts + manager.enforceUiReport）：
 *   1. 用户这轮没要稿子时，纯对话需求澄清 / 定调轮次直接放行，不误杀；
 *   2. 用户明确要稿（设计稿 / 原型 / 几个方案 …）时，必须交稿或在回复里明写「本轮只澄清需求」；
 *   3. 运行了出稿脚本（draft.mjs / preview.mjs build / generate-report.mjs）或引用了带目录的产物路径时，
 *      核对脚本签名与同目录 JSON 哈希，拦截缺失链接、手写假页与篡改内容；
 *   4. 纯文字里提到产物文件名（解释机制、引用代码）不算引用。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENFORCEMENT_PROMPT_MARK } from "../src/memory-enforcement.js";
import { PLATFORM_SKILLS_ROOT } from "../src/platform-skills.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { UI_CLARIFY_DECLARATION, UI_DRAFT_INTENT, UI_REPORT_OPT_OUT, uiReportProblems, usedUiSkill } from "../src/ui-report-check.js";
import type { ProjectedEvent } from "../src/types.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

const SKILL = join(PLATFORM_SKILLS_ROOT, "ui-design-refinement");
const RUN = "ui-20261124-1800-ab99";
const ev = (e: Partial<ProjectedEvent> & { turnNo: number }): ProjectedEvent =>
  ({ key: `k-${Math.random()}`, kind: "tool", source: "stream", parserVersion: "t", availability: "recorded", ...e } as ProjectedEvent);
const DEPLOYED = "/Users/u/.pi-agent-gui/slots/blue/skills/platform/ui-design-refinement";
const readSkill = (turnNo: number, base = DEPLOYED) =>
  ev({ turnNo, tool: { name: "read", input: JSON.stringify({ path: `${base}/SKILL.md` }), status: "completed" } });
const runScript = (turnNo: number, cmd: string, base = DEPLOYED) =>
  ev({ turnNo, tool: { name: "bash", input: JSON.stringify({ command: `node ${base}/scripts/${cmd}` }), status: "completed" } });
const userSays = (turnNo: number, text: string) =>
  ev({ turnNo, kind: "message", role: "user", text });

describe("usedUiSkill", () => {
  it("counts slash invocation, reading deployed SKILL.md, or running deployed script; ignores worktree dev copies", () => {
    expect(usedUiSkill([ev({ turnNo: 1, kind: "notice", key: "platform-skill:1", text: "已载入平台技能：界面打磨" })], 1, 1)).toBe(true);
    expect(usedUiSkill([readSkill(1)], 1, 1)).toBe(true);
    expect(usedUiSkill([runScript(1, "preview.mjs build --manifest m.json")], 1, 1)).toBe(true);
    expect(usedUiSkill([readSkill(1, "/repo/.pi-worktrees/rt-x/skills/platform/ui-design-refinement")], 1, 1)).toBe(false);
    expect(usedUiSkill([ev({ turnNo: 1, kind: "notice", key: "platform-skill:1", text: "已载入平台技能：产品宣传视频" })], 1, 1)).toBe(false);
    expect(usedUiSkill([readSkill(1)], 2, 3)).toBe(false);
  });
});

describe("uiReportProblems", () => {
  let dir: string, ws: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ui-report-")); ws = join(dir, "ws"); mkdirSync(ws); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const writeReport = (rel: string, json: Record<string, unknown> = { runId: RUN, mode: "review" }, metaSha?: string) => {
    const d = join(ws, rel); mkdirSync(d, { recursive: true });
    const raw = `${JSON.stringify(json, null, 2)}\n`;
    writeFileSync(join(d, "report.json"), raw);
    writeFileSync(join(d, "report.html"), `<!doctype html><meta name="pi-ui-report" content="${RUN}:${metaSha ?? createHash("sha256").update(raw).digest("hex")}"><body>x`);
    return join(d, "report.html");
  };

  const writePreview = (rel: string, json: Record<string, unknown> = { schemaVersion: 2, mode: "preview", runId: RUN, directions: [{ id: "A" }] }, metaSha?: string) => {
    const d = join(ws, rel); mkdirSync(d, { recursive: true });
    const raw = `${JSON.stringify(json, null, 2)}\n`;
    writeFileSync(join(d, "preview.json"), raw);
    writeFileSync(join(d, "preview.html"), `<!doctype html><meta name="pi-ui-preview" content="${RUN}:${metaSha ?? createHash("sha256").update(raw).digest("hex")}"><body>x`);
    return join(d, "preview.html");
  };

  it("allows conversation turns that do not ask for a draft", () => {
    expect(uiReportProblems({ events: [readSkill(1), userSays(1, "这页你觉得哪个按钮该在前？")], since: 1, turnNo: 1, assistantText: "开始前想和你确认两个问题：1. 更偏向稳重还是轻快？2. 优先手机还是桌面？", workspace: ws })).toBeUndefined();
    expect(uiReportProblems({ events: [readSkill(1), userSays(1, "后端接口挂了")], since: 1, turnNo: 1, assistantText: `${UI_REPORT_OPT_OUT}，这是后端接口问题。`, workspace: ws })).toBeUndefined();
    expect(uiReportProblems({ events: [], since: 1, turnNo: 1, assistantText: "普通对话", workspace: ws })).toBeUndefined();
  });

  it("requires a real draft when the user asks for one, unless the reply declares a clarification-only turn", () => {
    const ask = [readSkill(1), userSays(1, "/界面打磨 帮我出一版设置页的设计稿")];
    expect(UI_DRAFT_INTENT.test("帮我重新设计首页")).toBe(true);
    // 不交稿也不声明 → 提醒补齐
    expect(uiReportProblems({ events: ask, since: 1, turnNo: 1, assistantText: "我看了下现在的结构。", workspace: ws })![0]).toContain("用户这一轮要的是设计稿");
    // 明写本轮只澄清需求 → 放行（用户能看见为什么没给稿）
    expect(uiReportProblems({ events: ask, since: 1, turnNo: 1, assistantText: "本轮只澄清需求：更偏稳重还是轻快？", workspace: ws })).toBeUndefined();
    expect(UI_CLARIFY_DECLARATION.test("这轮先对齐方向，想确认两点")).toBe(true);
  });

  it("does not let a turn escape the check by skipping the skill: a hand-written draft is not a delivery", () => {
    const ask = [userSays(1, "给出设计稿")];
    const problems = uiReportProblems({ events: ask, since: 1, turnNo: 1, assistantText: "设计稿在这里：designs/footprints-nav/index.html", workspace: ws, skillRoot: "/slots/blue/skills/platform" })!;
    expect(problems[0]).toContain("用户这一轮要的是设计稿");
    expect(problems[0]).toContain("/slots/blue/skills/platform/ui-design-refinement/SKILL.md");
    expect(problems[0]).toContain("designs/");
    // 明写只澄清 / 未使用界面打磨 → 放行；用户没要稿 → 不管
    expect(uiReportProblems({ events: ask, since: 1, turnNo: 1, assistantText: "本轮只澄清需求：先确认方向", workspace: ws })).toBeUndefined();
    expect(uiReportProblems({ events: ask, since: 1, turnNo: 1, assistantText: `${UI_REPORT_OPT_OUT}，只是列了接口文档`, workspace: ws })).toBeUndefined();
    expect(uiReportProblems({ events: [userSays(1, "再看看这个报错")], since: 1, turnNo: 1, assistantText: "已定位", workspace: ws })).toBeUndefined();
    // 平台自己发的检查反馈里带「原型」字样，不算用户要稿
    const feedback = userSays(1, `${ENFORCEMENT_PROMPT_MARK}交互原型未通过`);
    expect(uiReportProblems({ events: [feedback], since: 1, turnNo: 1, assistantText: "好的", workspace: ws })).toBeUndefined();
  });

  it("does not treat a bare filename mentioned in prose as a citation", () => {
    const ask = [readSkill(1), userSays(1, "帮我出个设计稿")];
    // 只是解释机制时提到文件名，不应被判「引用了不存在的文件」；但仍需交稿或声明
    const problems = uiReportProblems({ events: ask, since: 1, turnNo: 1, assistantText: "出稿脚本会生成单文件交互预览稿（那个产物文件名就叫预览页），这轮先不动手。", workspace: ws })!;
    expect(problems.join(" ")).not.toContain("文件不存在");
    expect(uiReportProblems({ events: [readSkill(1), userSays(1, "看一下这页还有哪里丑")], since: 1, turnNo: 1, assistantText: "脚本会打包成 preview.html，并带签名。", workspace: ws })).toBeUndefined();
  });

  it("validates preview.html when an authoring script ran or a path is cited", () => {
    const good = writePreview(`.ui-refinement-runs/${RUN}`);
    const events = [readSkill(1), userSays(1, "帮我出个设计稿"), runScript(1, `preview.mjs build --run ${RUN} --manifest m.json`)];
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: `我准备了两套交互原型，点开体验：[preview.html](${good})`, workspace: ws })).toEqual([]);
    // 跑了出稿脚本但没附链接
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: "原型做好了，请查看。", workspace: ws })![0]).toContain("没有附上带目录的预览稿路径");
    // draft.mjs 也算出稿脚本，且 schemaVersion 3 的稿件通过
    const draftRun = [readSkill(1), userSays(1, "出一版设计稿"), runScript(1, `draft.mjs --manifest m.json`)];
    writePreview(`.ui-refinement-runs/${RUN}`, { schemaVersion: 3, mode: "preview", runId: RUN, directions: [{ id: "A" }], changeCount: 1 });
    expect(uiReportProblems({ events: draftRun, since: 1, turnNo: 1, assistantText: `新稿在这：[打开](${good})`, workspace: ws })).toEqual([]);
    // 手写假 preview.html（即使用户轮次没跑脚本）
    mkdirSync(join(ws, "fake")); writeFileSync(join(ws, "fake/preview.html"), "<html>假原型</html>");
    expect(uiReportProblems({ events: [readSkill(1), userSays(1, "出个设计稿")], since: 1, turnNo: 1, assistantText: "[原型](fake/preview.html)", workspace: ws })![0]).toContain("疑似手写");
    // 篡改 preview.json
    writeFileSync(join(ws, `.ui-refinement-runs/${RUN}/preview.json`), JSON.stringify({ schemaVersion: 3, mode: "preview", runId: RUN, directions: [{ id: "Z" }] }));
    expect(uiReportProblems({ events: draftRun, since: 1, turnNo: 1, assistantText: `[预览](${good})`, workspace: ws })![0]).toContain("被改过");
  });

  it("validates report.html for review and deliver modes", () => {
    const rev = writeReport(`.ui-refinement-runs/${RUN}`, { runId: RUN, mode: "review" });
    const del = writeReport(`deliver/${RUN}`, { runId: RUN, mode: "deliver" });
    const events = [readSkill(1), userSays(1, "帮我检查一下这页"), runScript(1, `generate-report.mjs --run ${RUN}`)];
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: `体检完成，详见 [report.html](${rev})`, workspace: ws })).toEqual([]);
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: `落地完成，详见 [report.html](${del})`, workspace: ws })).toEqual([]);
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: "检查完了，一切正常。", workspace: ws })![0]).toContain("没有附上带目录的报告路径");
    expect(uiReportProblems({ events: [readSkill(1)], since: 1, turnNo: 1, assistantText: `[report](${writeReport("bad", { runId: RUN, mode: "refine" })})`, workspace: ws })![0]).toContain("只能是 review");
  });
});

describe("contract: preview.mjs & generate-report.mjs pass platform check", () => {
  let repo: string, runs: string;
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8" });
  const node = (file: string, args: string[]) => spawnSync("node", [join(SKILL, "scripts", file), ...args, "--runs-dir", runs], { cwd: repo, encoding: "utf8" });

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "ui-contract-repo-")); runs = mkdtempSync(join(tmpdir(), "ui-contract-runs-"));
    git("init", "-q", "-b", "main"); mkdirSync(join(repo, "apps/word-detective"), { recursive: true });
    writeFileSync(join(repo, "apps/word-detective/index.html"), "<h1>v1</h1>\n"); git("add", "-A"); git("commit", "-q", "-m", "init");
  });
  afterEach(() => { rmSync(repo, { recursive: true, force: true }); rmSync(runs, { recursive: true, force: true }); });

  it("preview.mjs build outputs signed preview.html that passes uiReportProblems", () => {
    const protoDir = join(runs, "proto");
    mkdirSync(protoDir, { recursive: true });
    writeFileSync(join(protoDir, "a.html"), "<!doctype html><html><body><h1>方案 A</h1></body></html>");
    writeFileSync(join(protoDir, "manifest.json"), JSON.stringify({
      appId: "heji-web", appName: "Heji 主界面", title: "顶栏微调", requirement: "更清爽", viewports: ["mobile", "desktop"], themes: ["light", "dark"],
      directions: [{ id: "A", name: "克制风", screens: [{ id: "home", label: "首页", file: "a.html" }] }]
    }));
    const r = node("preview.mjs", ["build", "--run", RUN, "--manifest", join(protoDir, "manifest.json")]);
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as { previewHtml: string };
    expect(existsSync(out.previewHtml)).toBe(true);
    expect(git("status", "--porcelain")).toBe("");
    const events = [readSkill(1), runScript(1, `preview.mjs build --run ${RUN} --manifest m.json`)];
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: `请点开预览：[preview.html](${out.previewHtml})`, workspace: repo })).toEqual([]);
  });

  it("generate-report.mjs outputs signed report.html that passes uiReportProblems and detects tampering", () => {
    expect(node("snapshot.mjs", ["--workspace", repo, "--run", RUN]).status).toBe(0);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const shot = (name: string, theme: string, receipt: string) => {
      const f = join(runs, name); writeFileSync(f, png);
      expect(node("record-capture.mjs", ["--run", RUN, "--phase", "before", "--route", "/", "--viewport", "390x844", "--theme", theme, "--receipt", receipt, "--path", f]).status).toBe(0);
    };
    shot("l.png", "light", "r-light-0001"); shot("d.png", "dark", "r-dark-0001");
    writeFileSync(join(runs, RUN, "report.draft.json"), JSON.stringify({
      appId: "heji-web", mode: "review", status: "completed", verification: "not_run", inspection: "browser", summary: "检查摘要 <script>alert(1)</script>",
      findings: [{ id: "F1", severity: "Major", dimension: "consistency", location: "全局样式", impact: "夜间对比偏弱", evidence: ["receipt:r-dark-0001"], recommendation: "调深底色" }]
    }));
    const r = node("generate-report.mjs", ["--run", RUN]);
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as { reportHtml: string };
    const html = readFileSync(out.reportHtml, "utf8");
    expect(html).toContain("data:image/png;base64,");
    expect(html).not.toContain("<script>alert(1)</script>");
    const events = [readSkill(1), runScript(1, `generate-report.mjs --run ${RUN}`)];
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: `体检结果见 [report.html](${out.reportHtml})`, workspace: repo })).toEqual([]);
    writeFileSync(join(repo, ".ui-refinement-runs", RUN, "report.json"), `${readFileSync(join(repo, ".ui-refinement-runs", RUN, "report.json"), "utf8")} `);
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: `[report.html](${out.reportHtml})`, workspace: repo })![0]).toContain("被改过");
  });
});

describe("manager: enforceUiReport", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-ui-report-")); ws = join(dir, "work"); mkdirSync(ws);
    driver = new FakeDriver("codex");
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true, platformSkills: { switchesFile: join(dir, "switches.json") } });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });
  const say = (i: number, text: string) => {
    driver.turns[i]!.sink.event({ key: `msg-${i}`, kind: "message", role: "assistant", text, source: "stream", parserVersion: "t", availability: "recorded" });
    driver.turns[i]!.finish({ status: "completed" });
  };
  const start = async (prompt: string) =>
    (await mgr.create({ idempotencyKey: `ui-rep-${Math.random().toString(36).slice(2, 10)}`, runtimeKind: "codex", workspace: ws, title: "t", prompt, confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "test")).session.platformSessionId;

  it("allows clarification turns when /界面打磨 is used, and catches fake preview/report links", async () => {
    const pid = await start("/界面打磨 帮我重新设计首页");
    await until(() => driver.turns.length === 1);
    // 第一轮纯对话澄清：已经明写「本轮只澄清需求」→ 应当直接放行，不触发补救续发
    say(0, "本轮只澄清需求：1. 更偏向暖纸风还是清爽工具风？2. 需要兼顾 PC 桌面端吗？");
    await tick(150);
    expect(driver.turns).toHaveLength(1);

    // 新会话：引用手写的假 preview.html（带目录的真实引用）应当被门禁拦截
    const pid2 = await start("/界面打磨 帮我做一个方案");
    await until(() => driver.turns.length === 2);
    mkdirSync(join(ws, "fake"), { recursive: true });
    writeFileSync(join(ws, "fake/preview.html"), "<html>手写假原型</html>");
    say(1, "我给你画好了原型，点开看：[preview.html](fake/preview.html)");
    await until(() => driver.turns.length === 3);
    const feedback = driver.turns[2]!.args.prompt;
    expect(feedback.startsWith(ENFORCEMENT_PROMPT_MARK)).toBe(true);
    expect(feedback).toContain("疑似手写");
    expect(feedback).toContain("draft.mjs");
    expect(mgr.store.events(pid2).some((e) => e.key.startsWith("ui-report-enforce:") && e.text?.includes("第 1 次"))).toBe(true);
    // 仍返回无效回复直到提醒耗尽
    say(2, "还是这个 [preview.html](fake/preview.html)");
    await until(() => driver.turns.length === 4);
    say(3, "依然是 [preview.html](fake/preview.html)");
    await until(() => mgr.store.events(pid2).some((e) => e.text?.includes("仍未交付")));
    await tick(80);
    expect(driver.turns).toHaveLength(4);
    void pid;
  });

  it("auto-loads the skill on 设计稿 wording without a slash, then rejects a hand-written draft", async () => {
    const pid = await start("你review一下这页导航");
    await until(() => driver.turns.length === 1);
    say(0, "看完了，有两处对齐问题。");
    await tick(150);
    expect(driver.turns).toHaveLength(1);
    await mgr.sendTurn(pid, { idempotencyKey: `ui-auto-${Math.random().toString(36).slice(2, 10)}`, prompt: "给出设计稿", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.prompt.startsWith("【平台技能：界面打磨】")).toBe(true);
    expect(mgr.store.events(pid).some((e) => e.key.startsWith("platform-skill:") && e.text?.includes("界面打磨"))).toBe(true);
    say(1, "设计稿在这里：designs/footprints-nav/index.html");
    await until(() => driver.turns.length === 3);
    const feedback = driver.turns[2]!.args.prompt;
    expect(feedback.startsWith(ENFORCEMENT_PROMPT_MARK)).toBe(true);
    expect(feedback).toContain("draft.mjs");
    // 检查反馈本身带「原型」字样，但不会再自动展开技能
    expect(feedback.startsWith("【平台技能")).toBe(false);
  });

  it("asks for a real draft when the user wants one but the turn neither delivers nor declares clarification", async () => {
    await start("/界面打磨 给我出一版设置页的设计稿");
    await until(() => driver.turns.length === 1);
    say(0, "我先看了下现有的设置页结构，分成四个卡片。");
    await until(() => driver.turns.length === 2);
    const feedback = driver.turns[1]!.args.prompt;
    expect(feedback.startsWith(ENFORCEMENT_PROMPT_MARK)).toBe(true);
    expect(feedback).toContain("用户这一轮要的是设计稿");
    expect(feedback).toContain("本轮只澄清需求");
    expect(feedback).toContain("draft.mjs");
  });
});
