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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESIGN_CONTEXT_MARK } from "../src/design-drift.js";
import { ENFORCEMENT_PROMPT_MARK } from "../src/memory-enforcement.js";
import { PLATFORM_SKILLS_ROOT, USER_MESSAGE_MARK } from "../src/platform-skills.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { UI_CLARIFY_DECLARATION, UI_DRAFT_INTENT, UI_REPORT_OPT_OUT, UI_REVIEW_INTENT, uiReportProblems, usedUiSkill } from "../src/ui-report-check.js";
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
const PLAN_SHA = "a".repeat(64);
/** 平台记录的「清单锁定」工具事件：命令 + 输出里的计划哈希。 */
const lockEvent = (turnNo: number, seq: number, sha = PLAN_SHA, run = RUN) =>
  ev({ turnNo, seq, tool: { name: "bash", input: JSON.stringify({ command: `node ${DEPLOYED}/scripts/inspection-plan.mjs --run ${run} --lock` }), output: JSON.stringify({ locked: "x", sha256: sha }), status: "completed", exitCode: 0 } });
const captureEvent = (turnNo: number, seq: number, run = RUN, extra = "") =>
  ev({ turnNo, seq, tool: { name: "bash", input: JSON.stringify({ command: `node ${DEPLOYED}/scripts/record-capture.mjs --run ${run} --phase before ${extra}` }), status: "completed", exitCode: 0 } });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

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

  const planned = (mode: string) => ({ runId: RUN, mode, inspectionPlan: { runId: RUN }, inspectionPlanSha256: PLAN_SHA, ruleChecks: [] });
  const writeReport = (rel: string, json: Record<string, unknown> = planned("review"), metaSha?: string) => {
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
    expect(UI_DRAFT_INTENT.test("给手机端卡片出几个方案")).toBe(true);
    expect(UI_DRAFT_INTENT.test("把导航栏样式改版一下")).toBe(true);
    // 非 UI 讨论里的宽泛词（几个方案 / 改版 / 比之前的 / 原型）不误触发界面打磨
    expect(UI_DRAFT_INTENT.test("后端接口给我出几个方案")).toBe(false);
    expect(UI_DRAFT_INTENT.test("把 prompt 注入策略改版一下")).toBe(false);
    expect(UI_DRAFT_INTENT.test("分析一下这个架构比之前的有什么区别")).toBe(false);
    expect(UI_DRAFT_INTENT.test("写个 Python 压测脚本原型")).toBe(false);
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
    expect(uiReportProblems({ events: [readSkill(1), userSays(1, "看一下这页的文案有没有错字")], since: 1, turnNo: 1, assistantText: "脚本会打包成 preview.html，并带签名。", workspace: ws })).toBeUndefined();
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

  it("新交付的低保真少于三个方向须能在本轮用户消息里找到数量要求，旧稿仍可回看", () => {
    const data = { schemaVersion: 3, mode: "preview", runId: RUN, fidelity: "sketch", directions: [{ id: "A" }] };
    const cite = (text: string, draft = true) => uiReportProblems({
      events: [userSays(1, "只要一个方案"), readSkill(2), userSays(2, text), ...(draft ? [runScript(2, "draft.mjs --manifest m.json")] : [])],
      since: 2, turnNo: 2, assistantText: "[查看](demo/preview.html)", workspace: ws,
    });
    writePreview("demo", data);
    expect(cite("出设计稿")?.[0]).toContain("至少 3 个不同方向");
    expect(cite("找回之前的文件", false)).toEqual([]);
    writePreview("demo", { ...data, sketchDirectionRequest: "只要一个方案" });
    expect(cite("先出设计稿")?.[0]).toContain("用户原话");
    expect(cite("出设计稿，只要一个方案")).toEqual([]);
    writePreview("demo", { ...data, sketchDirectionRequest: "一个方案" });
    expect(cite("别再只给一个方案")?.[0]).toContain("用户原话");
    expect(cite("为什么又只给我一个方案？")?.[0]).toContain("用户原话");
  });

  it("validates report.html for review and deliver modes", () => {
    const rev = writeReport(`.ui-refinement-runs/${RUN}`, planned("review"));
    const del = writeReport(`deliver/${RUN}`, planned("deliver"));
    const events = [readSkill(1), userSays(1, "帮我检查一下这页"), lockEvent(1, 10), captureEvent(1, 11), runScript(1, `generate-report.mjs --run ${RUN}`)];
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: `体检完成，详见 [report.html](${rev})`, workspace: ws })).toEqual([]);
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: `落地完成，详见 [report.html](${del})`, workspace: ws })).toEqual([]);
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: "检查完了，一切正常。", workspace: ws })![0]).toContain("没有附上带目录的报告路径");
    expect(uiReportProblems({ events: [readSkill(1)], since: 1, turnNo: 1, assistantText: `[report](${writeReport("bad", { runId: RUN, mode: "refine" })})`, workspace: ws })![0]).toContain("只能是 review");
  });

  it("requires the inspection plan to be locked first: the platform's own tool record of --lock must match the report and precede screenshots", () => {
    const rev = writeReport(`.ui-refinement-runs/${RUN}`, planned("review"));
    const gen = runScript(1, `generate-report.mjs --run ${RUN}`);
    const say = `体检完成 [report.html](${rev})`;
    const problems = (events: ProjectedEvent[]) => uiReportProblems({ events: [readSkill(1), userSays(1, "帮我检查一下这页"), ...events], since: 1, turnNo: 1, assistantText: say, workspace: ws });
    // 没有平台记录的锁定（模型自己改文件 / 重建锁定文件）
    expect(problems([captureEvent(1, 11), gen])![0]).toContain("平台没有记录到这份报告的清单锁定");
    // 锁定输出的哈希与报告里的不一致
    expect(problems([lockEvent(1, 10, "b".repeat(64)), captureEvent(1, 11), gen])![0]).toContain("平台没有记录到这份报告的清单锁定");
    // 别的运行的锁定不算
    expect(problems([lockEvent(1, 10, PLAN_SHA, "ui-20261124-1800-zz00"), gen])![0]).toContain("平台没有记录到这份报告的清单锁定");
    // 先登记截图、后锁定
    expect(problems([captureEvent(1, 9), lockEvent(1, 10), gen])![0]).toContain("截图登记发生在清单锁定之前");
    // 查询截图清单不算登记
    expect(problems([captureEvent(1, 9, RUN, "--list"), lockEvent(1, 10), captureEvent(1, 11), gen])).toEqual([]);
    // 锁定在更早的回合也认
    expect(uiReportProblems({ events: [readSkill(1), lockEvent(1, 5), userSays(2, "帮我检查一下这页"), captureEvent(2, 20), runScript(2, `generate-report.mjs --run ${RUN}`)], since: 2, turnNo: 2, assistantText: say, workspace: ws })).toEqual([]);
    // 报告里没有清单 / 逐条结果（手拼 JSON 也过不了签名之外的这一关）
    const bare = writeReport("bare", { runId: RUN, mode: "review" });
    expect(uiReportProblems({ events: [readSkill(1), userSays(1, "帮我检查一下这页"), lockEvent(1, 10), gen], since: 1, turnNo: 1, assistantText: `[report.html](${bare})`, workspace: ws })![0]).toContain("没有已锁定的检查清单");
    // 只是引用旧报告（本轮没跑 generate-report）：老格式报告不拦
    expect(uiReportProblems({ events: [readSkill(1)], since: 1, turnNo: 1, assistantText: `旧报告 [report.html](${bare})`, workspace: ws })).toEqual([]);
  });

  it("recognises the flow when commands hide the skill path and run id behind shell variables (run id read from the script output)", () => {
    const rev = writeReport(`.ui-refinement-runs/${RUN}`, planned("review"));
    const vars = (turnNo: number, seq: number, rest: string, output: string) =>
      ev({ turnNo, seq, tool: { name: "bash", input: JSON.stringify({ command: `K=${DEPLOYED}/scripts; RUN=${RUN}; node $K/${rest}` }), output, status: "completed", exitCode: 0 } });
    const lock = vars(1, 10, "inspection-plan.mjs --run $RUN --lock", JSON.stringify({ locked: `/data/runs/${RUN}/inspection-plan.json`, sha256: PLAN_SHA }));
    const cap = vars(1, 11, "record-capture.mjs --run $RUN --phase before", JSON.stringify({ runId: RUN, recorded: {} }, null, 2));
    const gen = vars(1, 12, "generate-report.mjs --run $RUN", JSON.stringify({ runId: RUN }));
    const say = `体检完成 [report.html](${rev})`;
    const problems = (events: ProjectedEvent[]) => uiReportProblems({ events: [readSkill(1), userSays(1, "帮我检查一下这页"), ...events], since: 1, turnNo: 1, assistantText: say, workspace: ws });
    expect(problems([lock, cap, gen])).toEqual([]);
    // 变量写法也要核对：没有锁定记录、或先截图后锁定，照样被拦
    expect(problems([cap, gen])![0]).toContain("平台没有记录到这份报告的清单锁定");
    expect(problems([vars(1, 9, "record-capture.mjs --run $RUN --phase before", JSON.stringify({ runId: RUN }, null, 2)), lock, gen])![0]).toContain("截图登记发生在清单锁定之前");
  });

  it("an explicit request to inspect / accept a page needs the report, or a clarification-only declaration", () => {
    for (const t of ["帮我体检一下这个页面", "对设置页做一次界面验收", "页面体检", "落地验收", "UI 验收一下"]) expect(UI_REVIEW_INTENT.test(t), t).toBe(true);
    for (const t of ["你review下开源发布应用的设计问题", "Review 一下设置页面的设计", "评审下首页界面的体验问题", "检查一下这页哪里丑", "这个页面好不好看"]) expect(UI_REVIEW_INTENT.test(t), t).toBe(true);
    for (const t of ["检查 harness 页面检测逻辑", "验收和所有对外链接一律使用备用域名", "这个接口为什么慢", "review 下这个 PR 的设计", "review 一下这个接口的设计问题", "review 页面检测逻辑"]) expect(UI_REVIEW_INTENT.test(t), t).toBe(false);
    const ask = (...more: ProjectedEvent[]) => ({ events: [userSays(1, "帮我体检一下设置页"), ...more], since: 1, turnNo: 1, workspace: ws });
    // 没读技能、也没出报告
    expect(uiReportProblems({ ...ask(), assistantText: "设置页整体不错。" })![0]).toContain("界面体检 / 落地验收");
    // 读了技能但没出报告
    expect(uiReportProblems({ ...ask(readSkill(1)), assistantText: "我看了一下，问题不大。" })![0]).toContain("没有交付 generate-report.mjs 生成的报告");
    // 明写只澄清 / 未使用 → 放行
    expect(uiReportProblems({ ...ask(readSkill(1)), assistantText: "本轮只澄清需求：要查哪几个页面？" })).toBeUndefined();
    expect(uiReportProblems({ ...ask(), assistantText: `${UI_REPORT_OPT_OUT}，只是在聊接口。` })).toBeUndefined();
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
      appId: "heji-web", appName: "Heji 主界面", title: "顶栏微调", requirement: "更清爽", sketchDirectionRequest: "只要一个方案", viewports: ["mobile", "desktop"], themes: ["light", "dark"],
      directions: [{ id: "A", name: "克制风", screens: [{ id: "home", label: "首页", file: "a.html" }] }]
    }));
    const r = node("preview.mjs", ["build", "--run", RUN, "--manifest", join(protoDir, "manifest.json")]);
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as { previewHtml: string };
    expect(existsSync(out.previewHtml)).toBe(true);
    expect(git("status", "--porcelain")).toBe("");
    const events = [readSkill(1), userSays(1, "顶栏微调，只要一个方案"), runScript(1, `preview.mjs build --run ${RUN} --manifest m.json`)];
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: `请点开预览：[preview.html](${out.previewHtml})`, workspace: repo })).toEqual([]);
  });

  it("generate-report.mjs outputs signed report.html that passes uiReportProblems and detects tampering", () => {
    expect(node("snapshot.mjs", ["--workspace", repo, "--run", RUN]).status).toBe(0);
    // 用户勾选：手机 + 浅色 / 夜间 + 首屏（与下面登记的两张截图一致）；平台在用户于卡片上提交后写下 user-selection.json
    writeFileSync(join(runs, RUN, "user-selection.json"), JSON.stringify({ routes: ["/"], viewports: ["390x844"], themes: ["light", "dark"], states: ["initial"] }));
    const picked = node("inspection-plan.mjs", ["--run", RUN, "--app", "heji-web", "--routes", '["/"]', "--select", '{"viewports":["phone"],"themes":["light","dark"],"states":["initial"]}']);
    expect(picked.status, picked.stderr).toBe(0);
    const confirmedRules = node("inspection-plan.mjs", ["--run", RUN, "--confirm-rules", "{}"]);
    expect(confirmedRules.status, confirmedRules.stderr).toBe(0);
    writeFileSync(join(runs, RUN, "user-rules-confirmed.json"), JSON.stringify({ rulesDigest: JSON.parse(confirmedRules.stdout).rulesDigest }));
    const lock = node("inspection-plan.mjs", ["--run", RUN, "--lock"]);
    expect(lock.status, lock.stderr).toBe(0);
    const plan = JSON.parse(readFileSync(join(runs, RUN, "inspection-plan.json"), "utf8")).plan;
    const coverage = {
      ruleChecks: plan.rules.map((r: { id: string; applicable: boolean; reason: string }) => r.applicable ? ({ id: r.id, status: "failed", detail: "测试夹具：勾选后不留 not_run，这里只验证报告生成与签名", evidence: ["receipt:r-dark-0001"] }) : ({ id: r.id, status: "not_applicable", detail: r.reason })),
      usabilityChecks: plan.scenarios.filter((s: { applicable: boolean }) => s.applicable).map((s: { route: string; viewport: string; theme: string; state: string }) => ({ route: s.route, viewport: s.viewport, theme: s.theme, state: s.state,
        automatic: { status: "failed", detail: "测试夹具" }, visual: { status: "failed", detail: "测试夹具" } }))
    };
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const shot = (name: string, theme: string, receipt: string) => {
      const f = join(runs, name); writeFileSync(f, png);
      expect(node("record-capture.mjs", ["--run", RUN, "--phase", "before", "--route", "/", "--viewport", "390x844", "--theme", theme, "--receipt", receipt, "--path", f]).status).toBe(0);
    };
    shot("l.png", "light", "r-light-0001"); shot("d.png", "dark", "r-dark-0001");
    writeFileSync(join(runs, RUN, "report.draft.json"), JSON.stringify({
      appId: "heji-web", mode: "review", status: "completed", verification: "failed", inspection: "browser", summary: "检查摘要 <script>alert(1)</script>",
      ...coverage, findings: [{ id: "F1", severity: "Major", dimension: "consistency", location: "全局样式", impact: "夜间对比偏弱", evidence: ["receipt:r-dark-0001"], recommendation: "调深底色" }]
    }));
    const r = node("generate-report.mjs", ["--run", RUN]);
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as { reportHtml: string };
    const html = readFileSync(out.reportHtml, "utf8");
    expect(html).toContain("data:image/png;base64,");
    expect(html).not.toContain("<script>alert(1)</script>");
    const events = [readSkill(1), ev({ turnNo: 1, seq: 1, tool: { name: "bash", input: JSON.stringify({ command: `node ${DEPLOYED}/scripts/inspection-plan.mjs --run ${RUN} --lock` }), output: lock.stdout, status: "completed", exitCode: 0 } }), captureEvent(1, 2), runScript(1, `generate-report.mjs --run ${RUN}`)];
    expect(uiReportProblems({ events, since: 1, turnNo: 1, assistantText: `体检结果见 [report.html](${out.reportHtml})`, workspace: repo })).toEqual([]);
    // 锁定命令的输出被重定向 / 截断：平台认脚本旁路写下的 lock-record.json，但必须真有一次成功的 --lock 命令
    const redirected = [events[0]!, ev({ turnNo: 1, seq: 1, tool: { name: "bash", input: JSON.stringify({ command: `node ${DEPLOYED}/scripts/inspection-plan.mjs --run ${RUN} --lock > /tmp/out.json` }), output: "", status: "completed", exitCode: 0 } }), events[2]!, events[3]!];
    const ask = (evts: typeof events) => uiReportProblems({ events: evts, since: 1, turnNo: 1, assistantText: `体检结果见 [report.html](${out.reportHtml})`, workspace: repo });
    expect(ask(redirected)).toEqual([]);
    expect(ask([events[0]!, events[2]!, events[3]!])![0]).toContain("没有记录到这份报告的清单锁定"); // 一次锁定命令都没跑过
    const recordFile = join(repo, ".ui-refinement-runs", RUN, "lock-record.json");
    const record = readFileSync(recordFile, "utf8");
    writeFileSync(recordFile, record.replace(/[0-9a-f]{64}/, "0".repeat(64)));
    expect(ask(redirected)![0]).toContain("没有记录到这份报告的清单锁定"); // 旁路记录的哈希对不上
    writeFileSync(recordFile, record);
    expect(ask([events[0]!, events[2]!, ev({ turnNo: 1, seq: 3, tool: { name: "bash", input: JSON.stringify({ command: `node ${DEPLOYED}/scripts/inspection-plan.mjs --run ${RUN} --lock` }), output: "", status: "completed", exitCode: 0 } }), events[3]!])![0]).toContain("截图登记发生在清单锁定之前");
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
    await until(() => mgr.store.binding(pid)?.status === "idle" && !mgr.store.binding(pid)?.turns.at(-1)?.completionPending);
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
    await until(() => mgr.store.binding(pid)?.turns[0]?.completionPending === true);
    await expect(mgr.sendTurn(pid, { idempotencyKey: "ui-auto-during-check", prompt: "给出设计稿", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test")).rejects.toMatchObject({ code: "RT_BUSY" });
    await until(() => mgr.store.binding(pid)?.status === "idle" && !mgr.store.binding(pid)?.turns.at(-1)?.completionPending);
    expect(driver.turns).toHaveLength(1);
    await mgr.sendTurn(pid, { idempotencyKey: `ui-auto-${Math.random().toString(36).slice(2, 10)}`, prompt: "给出设计稿", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    // 通用工作区只读借用宿主的设计规范。首轮已涉及导航，续轮先提醒规范，再展开技能并保留用户原文。
    const events = mgr.store.events(pid);
    const design = events.find((e) => e.key === "platform-design:2")?.injection;
    const skill = events.find((e) => e.key === "platform-skill:2");
    expect(design?.text.startsWith(DESIGN_CONTEXT_MARK)).toBe(true);
    expect(skill?.text).toContain("界面打磨");
    expect(skill?.injection?.text.startsWith("【平台技能：界面打磨】")).toBe(true);
    expect(driver.turns[1]!.args.prompt).toBe(`${design?.text}\n\n${skill?.injection?.text}${USER_MESSAGE_MARK}给出设计稿`);
    say(1, "设计稿在这里：designs/footprints-nav/index.html");
    await until(() => driver.turns.length === 3);
    const feedback = driver.turns[2]!.args.prompt;
    expect(feedback.startsWith(ENFORCEMENT_PROMPT_MARK)).toBe(true);
    expect(feedback).toContain("draft.mjs");
    // 检查反馈本身带「原型」字样，但不会再自动展开技能
    expect(feedback).not.toContain("【平台技能");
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

  it("skips ui-report enforcement on pure read-only sessions without chatDraft (no contradiction), while still enforcing chat sessions that have chatDraft", async () => {
    // 1) Codex 问答会话草稿档案不可用（退回纯只读）：用户要高保真设计稿，模型遵守只读问「要我开始改吗？」→ 不得强约束打回
    (driver as unknown as { chatDraftAvailable: () => boolean }).chatDraftAvailable = () => false;
    const pidRo = (await mgr.create({
      idempotencyKey: "ui-ro-codex-chat", runtimeKind: "codex", workspace: ws, title: "t",
      prompt: "好的，先做高保真设计稿", confirmedProfileVersion: mgr.profile("codex")!.checkedAt, mode: "chat"
    }, "test")).session.platformSessionId;
    await until(() => driver.turns.length === 1);
    expect(driver.turns[0]!.args.chatDraft).toBeUndefined();
    say(0, "我先整理好三个方向的设计方案，要我开始改吗？");
    await until(() => mgr.store.binding(pidRo)?.status === "idle" && !mgr.store.binding(pidRo)?.turns.at(-1)?.completionPending);
    await tick(60);
    expect(driver.turns).toHaveLength(1);
    expect(mgr.store.events(pidRo).some((e) => e.key.startsWith("ui-report-enforce:"))).toBe(false);

    // 2) 非问答的纯只读模式会话（如 read-only）：同样不能写文件，不得强逼出稿
    (driver as unknown as { chatDraftAvailable: () => boolean }).chatDraftAvailable = () => true;
    const pidRoNormal = (await mgr.create({
      idempotencyKey: "ui-ro-codex-normal", runtimeKind: "codex", workspace: ws, title: "t",
      prompt: "给我出一版首页设计稿", confirmedProfileVersion: mgr.profile("codex")!.checkedAt, permissionMode: "read-only"
    }, "test")).session.platformSessionId;
    await until(() => driver.turns.length === 2);
    say(1, "当前只读模式无法生成文件，请切到可写模式。");
    await until(() => mgr.store.binding(pidRoNormal)?.status === "idle" && !mgr.store.binding(pidRoNormal)?.turns.at(-1)?.completionPending);
    await tick(60);
    expect(driver.turns).toHaveLength(2);

    // 3) QoderCN 问答会话（不在草稿区名单内）：同样纯只读，不得强逼出稿
    const qDriver = new FakeDriver("qodercn");
    const qMgr = new RuntimeSessionManager({ dataDir: join(dir, "data-qoder"), drivers: { qodercn: qDriver }, skipRecovery: true, platformSkills: { switchesFile: join(dir, "switches.json") } });
    try {
      qMgr.updateSettings({ workspaceRoots: [ws] }, "test"); await qMgr.probe("qodercn");
      const qPid = (await qMgr.create({
        idempotencyKey: "ui-ro-qoder-chat", runtimeKind: "qodercn", workspace: ws, title: "t",
        prompt: "给我出一版高保真设计稿", confirmedProfileVersion: qMgr.profile("qodercn")!.checkedAt, mode: "chat"
      }, "test")).session.platformSessionId;
      await until(() => qDriver.turns.length === 1);
      expect(qDriver.turns[0]!.args.chatDraft).toBeUndefined();
      qDriver.turns[0]!.sink.event({ key: "q-msg-0", kind: "message", role: "assistant", text: "问答阶段只读，先把方案列清楚，要我开始改吗？", source: "stream", parserVersion: "t", availability: "recorded" });
      qDriver.turns[0]!.finish({ status: "completed" });
      await until(() => qMgr.store.binding(qPid)?.status === "idle" && !qMgr.store.binding(qPid)?.turns.at(-1)?.completionPending);
      await tick(60);
      expect(qDriver.turns).toHaveLength(1);
    } finally { qMgr.shutdown(); }

    // 4) 对照：Antigravity 问答会话（已接草稿区）仍正常执行界面打磨交付校验
    const aDriver = new FakeDriver("antigravity");
    const aMgr = new RuntimeSessionManager({ dataDir: join(dir, "data-agy"), drivers: { antigravity: aDriver }, skipRecovery: true, platformSkills: { switchesFile: join(dir, "switches.json") } });
    try {
      aMgr.updateSettings({ workspaceRoots: [ws] }, "test"); await aMgr.probe("antigravity");
      await aMgr.create({
        idempotencyKey: "ui-draft-agy-chat", runtimeKind: "antigravity", workspace: ws, title: "t",
        prompt: "给我出一版高保真设计稿", confirmedProfileVersion: aMgr.profile("antigravity")!.checkedAt, mode: "chat"
      }, "test");
      await until(() => aDriver.turns.length === 1);
      expect(aDriver.turns[0]!.args.chatDraft).toBeDefined();
      aDriver.turns[0]!.sink.event({ key: "a-msg-0", kind: "message", role: "assistant", text: "我先看了下组件结构。", source: "stream", parserVersion: "t", availability: "recorded" });
      aDriver.turns[0]!.finish({ status: "completed" });
      await until(() => aDriver.turns.length === 2);
      expect(aDriver.turns[1]!.args.prompt.startsWith(ENFORCEMENT_PROMPT_MARK)).toBe(true);
      expect(aDriver.turns[1]!.args.prompt).toContain("draft.mjs");
    } finally { aMgr.shutdown(); }
  });
});
