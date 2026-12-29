import {createHash} from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENFORCEMENT_PROMPT_MARK, activeRulesOf, modelRuleId, composeFeedback, enforcementRule, frontendFilesOf, hostEvidenceFrom, memoryCheckResults, runRules, turnEvidence, unfinishedChainStart, type ActiveRule } from "../src/memory-enforcement.js";
import { RuntimeSessionManager } from "../src/manager.js";
import type { ProjectedEvent } from "../src/types.js";
import { dirtyChanges, type WorkspaceSnapshot } from "../src/workspace-evidence.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

const RULE: ActiveRule = { topicId: "t-1", ruleId: "ui-change-screenshot-table", statement: "界面改动后用表格对照改前改后截图。", topic: "界面汇报" };
const TABLE = ["| 维度 | 改前 | 改后 |", "| --- | --- | --- |", "| 手机浅色 390 | ![改前](shots/a-before.png) | ![改后](shots/a-after.png) |"].join("\n");
const EDIT = JSON.stringify({ file_path: "/repo/apps/web/public/memory-public.js", old_string: "a", new_string: "b" });

describe("ui-change-screenshot-table rule", () => {
  const rule = enforcementRule("ui-change-screenshot-table")!;
  it("只在本回合改了前端文件时才检查", () => {
    expect(rule.applies({ assistantText: "好了", editInputs: [] })).toBe(false);
    expect(rule.applies({ assistantText: "好了", editInputs: [JSON.stringify({ file_path: "/repo/packages/x/src/a.ts" })] })).toBe(false);
    expect(rule.applies({ assistantText: "好了", editInputs: [EDIT] })).toBe(true);
    expect(frontendFilesOf([JSON.stringify({ file_path: "/r/apps/web/public/styles.css" }), JSON.stringify({ file_path: "/r/apps/wrong-book/Foo.tsx" })])).toEqual(["r/apps/web/public/styles.css", "r/apps/wrong-book/Foo.tsx"]);
  });
  it("只认 App 前端目录：docs / designs / skills 里的 html、设计稿页不算界面改动", () => {
    const doc = JSON.stringify({ file_path: "/Users/k/pi-agent/.pi-worktrees/rt-x/docs/design/memory-architecture/index.html" });
    expect(rule.applies({ assistantText: "好了", editInputs: [doc] })).toBe(false);
    expect(frontendFilesOf([doc, "designs/notes/a.css", "skills/platform/x/starter.tsx", "videos/p/index.html", "docs/a/public/x.js"])).toEqual([]);
    expect(frontendFilesOf(["public/stats.js", "/r/apps/word-detective/index.html"])).toEqual(["public/stats.js", "r/apps/word-detective/index.html"]);
  });
  it("只检查「汇报要带截图对照」的记忆：具体样式取值（如间距 12px）的记忆不适用这条规则", () => {
    expect(rule.fits("界面改动后先给真实渲染截图，表格对照改前改后。")).toBe(true);
    expect(rule.fits("各应用标题栏下方到子 tab 的这段间距要统一为 12px，由共享样式统一覆盖。")).toBe(false);
  });
  it("改前 / 改后同一行并排两张图才通过", () => {
    expect(rule.check({ assistantText: TABLE, editInputs: [EDIT] })).toEqual({ pass: true });
  });
  it("没有任何截图：不通过，并说明怎么改", () => {
    const v = rule.check({ assistantText: "已改好，样式更紧凑。", editInputs: [EDIT] });
    expect(v.pass).toBe(false);
    expect(v.problem).toContain("没有「改前 / 改后」截图对照表");
    expect(v.fix).toContain("Markdown 表格");
  });
  it("截图嵌在句子里（不是表格）：不通过，问题里指出这一点", () => {
    const v = rule.check({ assistantText: "改前 ![a](shots/a.png) 和 ![b](shots/b.png)，上半是改前。", editInputs: [EDIT] });
    expect(v.pass).toBe(false);
    expect(v.problem).toContain("没有放进「改前 / 改后」对照表");
  });
  it("表格里每行只有一张图（没有并排对照）：不通过", () => {
    const t = ["| 维度 | 截图 |", "| --- | --- |", "| 浅色 | ![a](a.png) |", "| 夜间 | ![b](b.png) |"].join("\n");
    expect(rule.check({ assistantText: t, editInputs: [EDIT] }).pass).toBe(false);
  });
  it("宿主已注入证据表时，最终回复必须原样保留图片行（只收紧，不放宽原判定）", () => {
    const hostEvidence = { tables: ["| 维度 | 改前 | 改后 |\n| --- | --- | --- |\n| 手机 | ![改前](shots/a-before.png) | ![改后](shots/a-after.png) |"], images: ["shots/a-before.png", "shots/a-after.png"] };
    expect(rule.check({ assistantText: TABLE, editInputs: [EDIT], hostEvidence })).toEqual({ pass: true });
    const missing = rule.check({ assistantText: TABLE.replace("shots/a-after.png", "shots/other.png"), editInputs: [EDIT], hostEvidence });
    expect(missing.pass).toBe(false);
    expect(missing.problem).toContain("宿主已注入证据表");
    expect(missing.problem).toContain("shots/a-after.png");
    expect(missing.fix).toContain("原样保留");
    // 改写成无图表格仍按原有「没有截图对照表」分支拒绝，新分支不替代旧判定
    const noImages = rule.check({ assistantText: "| 维度 | 改前 | 改后 |\n| --- | --- | --- |\n| 手机 | 无 | 无 |", editInputs: [EDIT], hostEvidence });
    expect(noImages.pass).toBe(false);
    expect(noImages.problem).toContain("没有「改前 / 改后」截图对照表");
  });
  it("R1 规则与校验器改动只允新增/收紧：原有「不算改动」清单、通过标准与判定分支逐条保留", () => {
    const baselineScope = [
      "什么时候查：本回合改过 App 前端文件（apps/<应用>/ 下的 js、css、html、svg、tsx、vue，或 public/ 下的前端文件）",
      "怎么认定改过：按结果。回合开始和结束各取一次工作区状态（git status 的未提交文件 + 文件修改时间，再加期间本分支自己的提交），期间新增或变化的文件都算，不管是编辑工具、apply_patch、sed、重定向、tee，还是 python / node 脚本、cp、mv 写的；编辑工具事件里的路径一并计入（取并集）；取不到工作区状态时只看工具事件",
      "中断的回合：额度 / 失败 / 被停止中断的前几轮也算，改动一直记到下一次正常结束并检查为止",
      "不算改动：",
      "· docs/、designs/、skills/、videos/ 里的设计稿和示例页，以及各应用 .design/ 里的设计手册与合同页",
      "· 仅因运行 version-web-assets 更新入口页资源版本号（无其他前端文件改动）",
      "· 测试和脚本文件（test/、scripts/、*.test.*、*.config.*）、后端 .ts",
      "· tmp / temp / before / after / shots / evidence 等临时、对照、产物目录",
      "· ../ 上级路径",
    ];
    for (const line of baselineScope) expect(rule.scope).toContain(line);
    const baselineCriteria = [
      "通过：",
      "· 最终回复里有 Markdown 表格（| 开头并结尾的行，分隔行不算）",
      "· 至少一行里合计 2 张及以上截图（支持 Markdown 图片链接或平台反引号截图路径），改前、改后放同一行即通过",
      "· 或明确说明是「新页面 / 无改前」且表格里至少 2 行各带真实截图（如浅色 + 夜间或多宽度）",
      "不校验：图注是否写了「改前 / 改后」，只数图",
    ];
    for (const line of baselineCriteria) expect(rule.criteria).toContain(line);
    const source = readFileSync(new URL("../src/memory-enforcement.ts", import.meta.url), "utf8");
    const baselineBranches = [
      "const files = frontendFilesOf(ev.editInputs);\n    return files.length > 0 && !isOnlyAssetVersionBump(ev, files);",
      "const rows = tableRows(ev.assistantText);",
      "const compared = rows.filter((r) => r.reduce((n, c) => n + imagesIn(c), 0) >= 2).length;",
      "if (compared > 0) {",
      "const singleShotRows = rows.filter((r) => r.reduce((n, c) => n + imagesIn(c), 0) >= 1).length;",
      "if (singleShotRows >= 2 && NEW_PAGE_HINT.test(ev.assistantText)) return { pass: true };",
      "const files = frontendFilesOf(ev.editInputs).slice(0, 4).join(\"、\");",
      "const anyImage = imagesIn(ev.assistantText);",
    ];
    for (const fragment of baselineBranches) expect(source).toContain(fragment);
  });
});

describe("按结果取证：工作区快照对比", () => {
  const rule = enforcementRule("ui-change-screenshot-table")!;
  const snap = (files: Record<string, string>): WorkspaceSnapshot => ({ root: "/r", head: "h", files: new Map(Object.entries(files)) });
  it("新增或修改时间 / 大小变了的文件算本回合改过；开始时就脏、之后没动的不算", () => {
    const before = snap({ "apps/a/js/app.js": "1:10", "apps/a/styles.css": "1:20" });
    const after = snap({ "apps/a/js/app.js": "1:10", "apps/a/styles.css": "2:21", "apps/a/js/new.js": "3:5" });
    expect(dirtyChanges(before, after).sort()).toEqual(["apps/a/js/new.js", "apps/a/styles.css"]);
  });
  it("apps/<应用>/ 下的 js / svg 算前端文件；测试、脚本、配置文件不算", () => {
    expect(frontendFilesOf(["apps/challenge-island/js/app.js\napps/challenge-island/core.js\napps/challenge-island/icons/a.svg"])).toEqual(["apps/challenge-island/js/app.js", "apps/challenge-island/core.js", "apps/challenge-island/icons/a.svg"]);
    expect(frontendFilesOf(["apps/challenge-island/test/app-browser.test.ts\napps/a/test/x.js\napps/a/js/x.test.js\napps/a/scripts/build.js\napps/a/vite.config.js\napps/web/src/a.ts"])).toEqual([]);
  });
  it("回归（rt-5ba86245cf9d4347 第 3 轮）：python 脚本写文件，工具事件认不出；加上快照对比出的文件后照样检查，并列出改动的前端文件", () => {
    const py = ["python3 - <<'PY'", "p='js/app.js'", "s=open(p).read()", "s=s.replace('a','b')", "open(p,'w').write(s)", "PY"].join("\n");
    const mk = (over: Partial<ProjectedEvent>): ProjectedEvent => ({ key: Math.random().toString(), seq: 1, kind: "tool", recordedAt: "2026-11-12T23:00:00Z", source: "stream", parserVersion: "t", availability: "recorded", turnNo: 3, ...over });
    const events = [mk({ tool: { name: "bash", input: `cd /Users/k/pi-agent/apps/challenge-island && ${py}` } }), mk({ kind: "message", role: "assistant", text: "已完善，没有截图。" })];
    // 只看工具事件：漏判（这就是原来被跳过的原因）
    expect(rule.applies(turnEvidence(events, 3))).toBe(false);
    // 加上这一轮实际变化的文件（含测试和截图 png，它们不算界面）
    const changed = ["apps/challenge-island/js/app.js", "apps/challenge-island/styles.css", "apps/challenge-island/test/app-browser.test.ts", "docs/design/challenge-week-dots/step2-home-390.png"];
    const ev = turnEvidence(events, 3, 3, changed);
    expect(rule.applies(ev)).toBe(true);
    expect(frontendFilesOf(ev.editInputs)).toEqual(["apps/challenge-island/js/app.js", "apps/challenge-island/styles.css"]);
    const v = rule.check(ev);
    expect(v.pass).toBe(false);
    expect(v.problem).toContain("apps/challenge-island/js/app.js");
    expect(rule.check({ ...ev, assistantText: TABLE }).pass).toBe(true);
  });
  it("规则声明要按结果取证；入口域名、北京时间规则不需要", () => {
    expect(rule.usesWorkspaceChanges).toBe(true);
    expect(enforcementRule("entry-domain")?.usesWorkspaceChanges).toBeUndefined();
  });
});

describe("evidence & feedback", () => {
  const ev = (over: Partial<ProjectedEvent>): ProjectedEvent => ({ key: Math.random().toString(), seq: 1, kind: "message", recordedAt: "2026-11-11T00:00:00Z", source: "stream", parserVersion: "t", availability: "recorded", turnNo: 1, ...over });
  it("turnEvidence 只取本回合：助手消息拼接、改文件类工具输入；流式片段与读文件类工具不算", () => {
    const e = turnEvidence([
      ev({ role: "assistant", text: "第一段" }), ev({ role: "assistant", text: "半截", partial: true }), ev({ role: "assistant", text: "第二段" }),
      ev({ kind: "tool", tool: { name: "Edit", input: EDIT } }), ev({ kind: "tool", tool: { name: "Read", input: EDIT } }),
      ev({ role: "assistant", text: "别的回合", turnNo: 2 })
    ], 1);
    expect(e.assistantText).toBe("第一段\n\n第二段");
    expect(e.editInputs).toEqual([EDIT]);
  });
  it("被中断的回合不算检查过：从本轮往前数连续没正常结束的回合，改动并进本轮证据", () => {
    const t = (turnNo: number, status: string) => ({ turnNo, status });
    expect(unfinishedChainStart([t(1, "completed"), t(2, "completed")], 3)).toBe(3);
    expect(unfinishedChainStart([t(1, "completed"), t(2, "interrupted"), t(3, "running")], 3)).toBe(2);
    expect(unfinishedChainStart([t(1, "failed"), t(2, "cancelled"), t(3, "interrupted"), t(4, "running")], 4)).toBe(1);
    expect(unfinishedChainStart([t(1, "interrupted"), t(2, "completed"), t(3, "completed")], 4)).toBe(4);
    const events = [ev({ turnNo: 1, kind: "tool", tool: { name: "Edit", input: EDIT } }), ev({ turnNo: 2, role: "assistant", text: "核对完毕，截图在 evidence/ 目录" })];
    const rule = enforcementRule("ui-change-screenshot-table")!;
    expect(rule.applies(turnEvidence(events, 2))).toBe(false);
    expect(rule.applies(turnEvidence(events, 2, unfinishedChainStart([{ turnNo: 1, status: "interrupted" }], 2)))).toBe(true);
  });
  it("跳过留痕：只有改过界面的会话、这一轮没改界面时才留「未检查」，纯聊天会话不提", () => {
    const active = [RULE];
    const chat = runRules(active, { assistantText: "好", editInputs: [], sessionEditInputs: [] });
    expect(chat).toEqual({ failed: [], passed: [], skipped: [] });
    const ui = runRules(active, { assistantText: "好", editInputs: [], sessionEditInputs: [EDIT] });
    expect(ui.failed).toEqual([]);
    expect(ui.skipped).toHaveLength(1);
    expect(ui.skipped[0]!.note).toContain("没有检查截图对照表");
    expect(runRules(active, { assistantText: "好", editInputs: [EDIT], sessionEditInputs: [EDIT] }).skipped).toEqual([]);
  });
  it("三个 runtime 的改文件事件都认：Claude Edit、Pi edit、Codex「文件修改」（路径列表）、shell 里的 apply_patch / sed -i；读文件和普通命令不算", () => {
    const tools = [
      ev({ kind: "tool", tool: { name: "Edit", input: EDIT } }),
      ev({ kind: "tool", tool: { name: "edit", input: JSON.stringify({ path: "apps/web/public/styles.css" }) } }),
      ev({ kind: "tool", tool: { name: "文件修改", input: "apps/web/public/memory-public.js\napps/web/src/a.ts" } }),
      ev({ kind: "tool", tool: { name: "命令", input: "apply_patch <<'EOF'\n*** Update File: apps/web/public/index.html\nEOF" } }),
      ev({ kind: "tool", tool: { name: "Bash", input: "sed -i 's/a/b/' apps/web/public/styles.css" } }),
      ev({ kind: "tool", tool: { name: "命令", input: "grep -n foo apps/web/public/styles.css" } }),
      ev({ kind: "tool", tool: { name: "Read", input: EDIT } })
    ];
    const e = turnEvidence(tools, 1);
    expect(e.editInputs).toHaveLength(5);
    expect(enforcementRule("ui-change-screenshot-table")!.applies({ assistantText: "", editInputs: [e.editInputs[2]!] })).toBe(true);
  });
  it("shell 里只认被写入的路径：给截图留「改前」副本不算改前端；真正的 sed -i / 重定向 / apply_patch 才算", () => {
    const only = (input: string) => frontendFilesOf(turnEvidence([ev({ kind: "tool", tool: { name: "命令", input } })], 1).editInputs);
    // 复现线上的误报：git show 取改前版本，写到 tmp/before 里
    expect(only("git show HEAD:apps/web/public/styles.css > tmp/before/styles.css && cp apps/web/public/styles.css ../public/styles.css.bak")).toEqual([]);
    expect(only("cat apps/web/public/styles.css | grep rt-memory")).toEqual([]);
    expect(only("sed -i '' 's/a/b/' apps/web/public/stats.js")).toEqual(["apps/web/public/stats.js"]);
    expect(only("cat > apps/web/public/new-page.html <<'EOF'\n<p>x</p>\nEOF")).toEqual(["apps/web/public/new-page.html"]);
    expect(only("apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: apps/web/public/styles.css\n*** End Patch\nEOF")).toEqual(["apps/web/public/styles.css"]);
    // 同一条命令里既写真文件又写临时副本：只算真文件
    expect(only("cp a.css tmp/x.css; sed -i 's/a/b/' apps/web/public/memory-public.js")).toEqual(["apps/web/public/memory-public.js"]);
    // 路径里带 git 引用前缀、或在临时 / 证据目录里，不算改动
    expect(frontendFilesOf(["HEAD:apps/web/public/styles.css", "/private/tmp/x/shots/a.css", "docs/requirements/x/evidence/a.html"])).toEqual(["apps/web/public/styles.css"]);
  });
  it("activeRulesOf 取最近一次注入登记的规则", () => {
    expect(activeRulesOf([ev({ kind: "notice", injection: { label: "平台公共记忆", text: "x", count: 1, rules: [RULE] } })])).toEqual([RULE]);
    expect(activeRulesOf([ev({ kind: "notice", injection: { label: "平台公共记忆", text: "x", count: 1 } })])).toEqual([]);
  });
  it("反馈带记忆原句、问题、怎么改，并标明是平台自动消息", () => {
    const { failed } = runRules([RULE], { assistantText: "好了", editInputs: [EDIT] });
    const msg = composeFeedback(failed, 0);
    expect(msg.startsWith(ENFORCEMENT_PROMPT_MARK)).toBe(true);
    expect(msg).toContain("界面改动后用表格对照改前改后截图。");
    expect(msg).toContain("问题：");
    expect(msg).toContain("怎么改：");
    expect(msg).toContain("第 1 次");
  });
  it("同一规则、同样问题的多条记忆合并成一段反馈，只列一次改法", () => {
    const two = [RULE, { ...RULE, topicId: "t-2", topic: "间距", statement: "标题栏到子 tab 间距 12px。" }];
    const { failed } = runRules(two, { assistantText: "好了", editInputs: [EDIT] });
    expect(failed).toHaveLength(2);
    const msg = composeFeedback(failed, 0);
    expect(msg).toContain("记忆「界面汇报」");
    expect(msg).toContain("记忆「间距」");
    expect(msg.split("检查项：")).toHaveLength(2);
    expect(msg.split("怎么改：")).toHaveLength(2);
    expect(msg).not.toContain("（1）");
  });
  it("memoryCheckResults：每条登记规则一个结果；通过 / 不通过 / 未检查之外的都是不适用，模型规则标 model", () => {
    const model: ActiveRule = { topicId: "t-2", ruleId: modelRuleId("t-2"), statement: "s", topic: "模型规则", title: "x", spec: { node: "turn-end", scope: "a", criteria: "b", feedback: "c" } };
    const skip: ActiveRule = { ...RULE, topicId: "t-3" }, na: ActiveRule = { topicId: "t-4", ruleId: "entry-domain", statement: "s", topic: "域名" };
    expect(memoryCheckResults([RULE, model, skip, na], { passed: [model], failed: [{ rule: RULE, title: "t", problem: "没有对照表", fix: "补" }], skipped: [{ rule: skip, note: "这一轮没改界面" }] })).toEqual([
      { topicId: "t-1", ruleId: "ui-change-screenshot-table", by: "code", o: "fail", note: "没有对照表" },
      { topicId: "t-2", ruleId: "model:t-2", by: "model", o: "pass" },
      { topicId: "t-3", ruleId: "ui-change-screenshot-table", by: "code", o: "skip", note: "这一轮没改界面" },
      { topicId: "t-4", ruleId: "entry-domain", by: "code", o: "na" }
    ]);
  });

  it("未登记的规则 id 被忽略，不会让回合失败", () => {
    expect(runRules([{ ...RULE, ruleId: "no-such-rule" }], { assistantText: "x", editInputs: [EDIT] })).toEqual({ failed: [], passed: [], skipped: [] });
  });
});

const ev0 = (over: Partial<ProjectedEvent>): ProjectedEvent => ({ key: Math.random().toString(), seq: 1, kind: "message", recordedAt: "2026-11-11T00:00:00Z", source: "stream", parserVersion: "t", availability: "recorded", turnNo: 1, ...over });

describe("entry-domain rule（入口链接只用国内入口域名）", () => {
  const rule = enforcementRule("entry-domain")!;
  const run = (assistantText: string, commandInputs: string[] = []) => ({ assistantText, editInputs: [] as string[], commandInputs });
  it("四要素齐全，且只挂给讲入口域名的记忆", () => {
    expect(rule.node).toBe("turn-end");
    expect([rule.scope, rule.criteria, rule.feedback].every((x) => x.length > 10)).toBe(true);
    expect(rule.fits("所有入口链接和验收核查都使用 console.example.com，不再用 primary.example.com。")).toBe(true);
    expect(rule.fits("改动前先确认需求和方案。")).toBe(false);
  });
  it("v4.33：记忆写成「备用域名 / 主域名」也能挂这条代码规则（线上那条就是这样写的，之前挂不上只能每轮调模型判）", () => {
    expect(rule.fits("验收和所有对外链接（含分享链接）一律使用备用域名，不要使用主域名。")).toBe(true);
    expect(rule.fits("所有验收、公网核查和对外入口链接都一律使用备用域名，不要使用主域名。")).toBe(true);
    expect(rule.fits("备用域名的证书要每月检查一次。")).toBe(false);
  });
  it("回复里没有入口网址：不检查", () => {
    expect(rule.applies(run("已改好，测试通过。"))).toBe(false);
  });
  it("给出旧入口链接：不通过，问题里指出旧网址、改法指向国内入口", () => {
    const ev = run("已上线：[打开](https://primary.example.com/#/rt/abc)");
    expect(rule.applies(ev)).toBe(true);
    const v = rule.check(ev);
    expect(v.pass).toBe(false);
    expect(v.problem).toContain("primary.example.com/#/rt/abc");           // 问题里指出具体是哪个旧网址
    expect(v.fix).toContain("console.example.com");              // 改法指向国内入口
  });
  it("国内入口通过；代码块、行内代码、引用行、说明旧入口的行、本地地址都不算", () => {
    expect(rule.check(run("已上线：[打开](https://console.example.com/#/rt/abc)")).pass).toBe(true);
    const text = ["已上线：https://console.example.com/", "```", "https://primary.example.com/log", "```", "日志里是 `https://primary.example.com/x`", "> 平台通知：https://primary.example.com 已上线", "不再用 https://primary.example.com 这个旧入口。", "本地 http://127.0.0.1:8780/ 已验证"].join("\n");
    const ev = run(text);
    expect(rule.applies(ev)).toBe(true);
    expect(rule.check(ev)).toEqual({ pass: true });
  });
  it("验收用 curl / 浏览器访问了旧入口：不通过；grep 搜旧域名这类不算访问", () => {
    expect(rule.check(run("验收完成。", ["curl -s https://primary.example.com/api/health"])).pass).toBe(false);
    const ev = turnEvidence([
      ev0({ kind: "tool", tool: { name: "Bash", input: "grep -rn 'https://primary.example.com' docs/" } }),
      ev0({ kind: "tool", tool: { name: "Bash", input: "curl -s https://console.example.com/api/health" } }),
      ev0({ kind: "tool", tool: { name: "browser_navigate", input: JSON.stringify({ url: "https://primary.example.com/#/memory" }) } })
    ], 1);
    expect(ev.commandInputs).toHaveLength(2);
    expect(rule.check({ ...ev, assistantText: "" }).pass).toBe(false);
  });
});

describe("beijing-time rule（时间表达以北京时间为主）", () => {
  const rule = enforcementRule("beijing-time")!;
  const ev = (assistantText: string) => ({ assistantText, editInputs: [] as string[] });
  it("四要素齐全，只挂给讲北京时间 / 时区的记忆", () => {
    expect(rule.node).toBe("turn-end");
    expect([rule.scope, rule.criteria, rule.feedback].every((x) => x.length > 10)).toBe(true);
    expect(rule.fits("时间表达默认按北京时间（UTC+8）。")).toBe(true);
    expect(rule.fits("界面改动后给截图。")).toBe(false);
  });
  it("没有带时区的时刻：不检查", () => {
    expect(rule.applies(ev("明天 14:30 开会。"))).toBe(false);
    expect(rule.applies(ev("用 UTC 存储，不展示给用户。"))).toBe(false);
  });
  it("只写 UTC / 洛杉矶时间、没写北京时间：不通过，并指出那一行", () => {
    const t = ev("定时任务下次运行：06:30 UTC。");
    expect(rule.applies(t)).toBe(true);
    const v = rule.check(t);
    expect(v.pass).toBe(false);
    expect(v.problem).toContain("06:30 UTC");
    expect(rule.check(ev("账单窗口 11-12 09:00 洛杉矶时间截止。")).pass).toBe(false);
  });
  it("北京时间为主、UTC 只作补充：通过；代码块和行内代码里的时间戳不算", () => {
    expect(rule.check(ev("下次运行：14:30 北京时间（06:30 UTC）。")).pass).toBe(true);
    expect(rule.check(ev("下次运行：14:30 UTC+8，约 06:30 UTC。")).pass).toBe(true);
    expect(rule.check(ev("日志：`2026-11-12 06:30 UTC` 已写入。\n```\n06:30 UTC job done\n```")).pass).toBe(true);
  });
});

describe("manager: 回合结束校验强约束", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  beforeEach(async () => {
    vi.useFakeTimers();
    dir = mkdtempSync(join(tmpdir(), "rt-enf-")); ws = join(dir, "work"); mkdirSync(ws);
    driver = new FakeDriver("codex");
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
    mgr.setPublicMemoryProvider(() => ({ text: "【平台公共记忆】\n强约束：\n- 界面改动后用表格对照改前改后截图。", count: 1, rules: [RULE] }));
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); vi.useRealTimers(); });
  const say = (turn: number, text: string, edit = false) => {
    const sink = driver.turns[turn]!.sink;
    if(text===TABLE)for(const name of ["a-before","a-after"]){
      const path=join(ws,"shots",name+".png");mkdirSync(join(ws,"shots"),{recursive:true});writeFileSync(path,"fixture-image");
      const receipt={receiptId:`fixture-${turn}-${name}`,sessionId:driver.turns[turn]!.args.platformSessionId,turnId:driver.turns[turn]!.args.clientMessageId,path,sha256:createHash("sha256").update("fixture-image").digest("hex")};
      sink.event({key:`receipt-${turn}-${name}`,kind:"tool",source:"platform",parserVersion:"platform-browser@1",availability:"recorded",tool:{name:"platform_browser.receipt",output:JSON.stringify(receipt),status:"completed"}});
      sink.event({key:`native-${turn}-${name}`,kind:"tool",source:"stream",parserVersion:"t",availability:"recorded",tool:{name:"platform_browser.browser",input:JSON.stringify({action:"screenshot"}),output:JSON.stringify(receipt),status:"completed"}});
    }
    if (edit) sink.event({ key: `edit-${turn}`, kind: "tool", tool: { name: "Edit", input: EDIT, output: "ok", status: "completed" }, source: "stream", parserVersion: "t", availability: "recorded" });
    sink.event({ key: `msg-${turn}`, kind: "message", role: "assistant", text, source: "stream", parserVersion: "t", availability: "recorded" });
  };
  const start = async () => {
    const { session } = await mgr.create({ idempotencyKey: "enf-create-1", runtimeKind: "codex", workspace: ws, title: "t", prompt: "改一下样式", confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    await until(() => driver.turns.length === 1);
    return session.platformSessionId;
  };

  it("同轮有通过和失败时，两种明细均保留，反馈仍正常续发", async () => {
    mgr.setPublicMemoryProvider(() => ({ text: "公共记忆", count: 2, rules: [RULE, { topicId: "t-domain", ruleId: "entry-domain", topic: "入口链接", statement: "所有入口链接使用 console.example.com" }] }));
    const pid = await start();
    say(0, "已修改，使用 https://console.example.com 验证。", true);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 2, 12000);
    const checks = mgr.store.events(pid).filter(e => e.turnNo === 1 && e.enforcement);
    expect(checks.map(e => e.enforcement!.phase)).toEqual(["passed", "failed"]);
    expect(new Set(checks.map(e => e.key)).size).toBe(2);
    expect(checks[0]!.enforcement!.rules[0]!.topicId).toBe("t-domain");
    expect(driver.turns[1]!.args.prompt).toContain(ENFORCEMENT_PROMPT_MARK);
  });

  it("自动补齐只展示一个轮次，核验期间没有完成态，最终只发布一次完成", async () => {
    const ended: number[] = [];
    mgr.setPublicMemoryObserver({ turnEnded: e => { ended.push(e.turnNo); } });
    const pid = await start();
    say(0, "已改好。", true);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => !!mgr.store.binding(pid)!.turns[0]?.completionPending);
    expect(mgr.sessionView(pid).session).toMatchObject({ status: "running", turns: [{ status: "running", displayTurnNo: 1 }] });
    expect(mgr.sessionView(pid).session.turns[0]!.endedAt).toBeUndefined();
    expect(ended).toEqual([]);
    expect((await mgr.directory({ includeHistory: false })).entries.find(e => e.id === pid)?.latestTurn).toMatchObject({ status: "running" });
    await until(() => driver.turns.length === 2, 12000);
    expect(mgr.store.binding(pid)!.turns).toHaveLength(2);
    expect(mgr.store.binding(pid)!.turns[1]!.continuationOf).toBe(1);
    expect(mgr.sessionView(pid).session.turns).toHaveLength(1);
    expect((await mgr.directory({ includeHistory: false })).entries.find(e => e.id === pid)?.latestTurn).toMatchObject({ turnNo: 1, status: "running" });
    expect(mgr.sessionView(pid).session.turns[0]).toMatchObject({ displayTurnNo: 1, executionTurnNos: [1, 2], promptPreview: "改一下样式" });
    expect(ended).toEqual([]);
    say(1, TABLE);
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => ended.length === 1, 12000);
    expect(ended).toEqual([2]);
    expect(mgr.sessionView(pid).session.turns).toHaveLength(1);
    expect(mgr.sessionView(pid).session.turns[0]).toMatchObject({ status: "completed", displayTurnNo: 1 });
    expect(mgr.store.events(pid).filter(e => e.kind === "turn-status" && e.status === "completed" && !e.completionPending)).toHaveLength(1);
    // 用户新输入才开启可见的下一轮；内部执行号仍可追溯。
    await mgr.sendTurn(pid, { idempotencyKey: "logical-next-user", prompt: "下一件事", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    expect(mgr.sessionView(pid).session.turns.map(t => t.displayTurnNo)).toEqual([1, 2]);
  }, 30000);

  it("检查期间停止后，即使判定模型迟到返回失败也不会重启", async () => {
    let resolve!: (v: { applies: boolean; pass: boolean; problem: string; fix: string }) => void;
    let judging = false;
    mgr.setPublicMemoryProvider(() => ({ text: "规则", count: 1, rules: [{ ...RULE, ruleId: modelRuleId("stop-test"), spec: { node: "turn-end", scope: "本轮", criteria: "符合要求", feedback: "补齐" } }] }));
    mgr.setModelRuleJudge(() => { judging = true; return new Promise(r => { resolve = r; }); });
    const pid = await start();
    say(0, "好了"); driver.turns[0]!.finish({ status: "completed" });
    await until(() => judging, 12000);
    expect((await mgr.interrupt(pid, "test")).noop).toBe(false);
    resolve({ applies: true, pass: false, problem: "缺项", fix: "补齐" });
    await tick(300);
    expect(driver.turns).toHaveLength(1);
    expect(mgr.sessionView(pid).session.turns[0]!.status).toBe("cancelled");
  }, 15000);

  it("没做到：自动把反馈发给同一会话；补齐后通过，会话里留下通知", async () => {
    const pid = await start();
    say(0, "已改好。", true);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 2, 12000);
    expect(driver.turns[1]!.args.prompt).toContain(ENFORCEMENT_PROMPT_MARK);
    expect(driver.turns[1]!.args.prompt).toContain("怎么改：");
    expect(mgr.store.events(pid).some((e) => e.kind === "notice" && e.text?.startsWith("强约束检查未通过"))).toBe(true);
    // 第二轮补上对照表（没有再改文件）→ 通过
    say(1, TABLE);
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => mgr.store.events(pid).some((e) => e.enforcement?.phase === "passed"), 12000);
    expect(driver.turns).toHaveLength(2);
    // 侧栏「公共记忆」卡片的数据：载入时登记了规则；两次校验记录（未通过已反馈 → 补救后通过），带每条规则的问题与改法
    const page = await mgr.injections(pid);
    expect(page.items[0]!.notice).toBe("已载入平台公共记忆：1 条，其中 1 条强约束已登记检查规则（每轮结束后校验）");
    expect(page.items[0]!.rules).toEqual([{ ...RULE, title: "界面改动汇报：改前/改后截图对照表" }]);
    expect(page.checks.map((c) => [c.phase, c.attempt, c.turnNo])).toEqual([["failed", 0, 1], ["passed", 1, 2]]);
    expect(page.checks[0]!.rules[0]).toMatchObject({ topic: "界面汇报", title: "界面改动汇报：改前/改后截图对照表" });
    expect(page.checks[0]!.rules[0]!.problem).toContain("没有「改前 / 改后」截图对照表");
    expect(page.checks[0]!.rules[0]!.fix).toContain("Markdown 表格");
    expect(page.checks[1]!.notice).toBe("强约束检查通过：「界面汇报」（补救后）");
    // 平台自动反馈不是用户消息：不进消息导航（只剩用户自己发的第一条）
    expect((await mgr.messageIndex(pid)).items.map((i) => i.summary)).toEqual(["改一下样式"]);
  }, 30000);

  it("DeepSeek 写的规则（没有对应代码）：回合结束由判定模型按四要素核对；没通过就自动反馈、补齐后通过；判定模型不可用时放行并留「未检查」", async () => {
    const MODEL: ActiveRule = { topicId: "t-9", ruleId: modelRuleId("t-9"), statement: "部署前必须确认。", topic: "部署确认", title: "部署前先确认", spec: { node: "turn-end", scope: "本回合有部署命令才检查", criteria: "部署前要有用户确认", feedback: "先停下，等用户确认后再部署" } };
    mgr.setPublicMemoryProvider(() => ({ text: "【平台公共记忆】\n强约束：\n- 部署前必须确认。", count: 1, rules: [MODEL] }));
    const seen: string[] = [];
    let verdict: { applies: boolean; pass: boolean; problem?: string; fix?: string } | null = { applies: true, pass: false, problem: "没确认就部署了", fix: "1. 先停下，说明要部署的内容" };
    mgr.setModelRuleJudge(async ({ rule, evidence }) => { seen.push(`${rule.ruleId}|${evidence.assistantText}`); return verdict; });
    const pid = await start();
    say(0, "已部署。");
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 2, 12000);
    expect(driver.turns[1]!.args.prompt).toContain(ENFORCEMENT_PROMPT_MARK);
    expect(driver.turns[1]!.args.prompt).toContain("记忆「部署确认」：部署前必须确认。");
    expect(driver.turns[1]!.args.prompt).toContain("没确认就部署了");
    verdict = { applies: true, pass: true };
    say(1, "已向你确认。");
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => mgr.store.events(pid).some((e) => e.enforcement?.phase === "passed"), 12000);
    expect(seen).toEqual(["model:t-9|已部署。", "model:t-9|已向你确认。"]);
    const page = await mgr.injections(pid);
    expect(page.items[0]!.rules).toEqual([{ topicId: "t-9", ruleId: "model:t-9", topic: "部署确认", statement: "部署前必须确认。", title: "部署前先确认" }]);
    expect(page.checks.map((c) => [c.phase, c.rules[0]!.title])).toEqual([["failed", "部署前先确认"], ["passed", "部署前先确认"]]);
    // 判定模型不可用：不发反馈、会话照常，留一条「未检查」
    verdict = null;
    await mgr.sendTurn(pid, { idempotencyKey: "enf-next", prompt: "再来一次", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 3, 12000);
    say(2, "又部署了。");
    driver.turns[2]!.finish({ status: "completed" });
    await until(() => mgr.store.events(pid).some((e) => e.enforcement?.phase === "skipped"), 12000);
    await tick(300);
    expect(driver.turns).toHaveLength(3);
  }, 45000);

  it("回合结束按最新规则检查：老会话首轮登记的是模型规则，记忆库后来把它改挂代码规则 → 下一轮起不再调判定模型；读不到 / 找不到编号照登记时的查；不再是强约束就不查", async () => {
    // 线上 2026-12-13：「备用域名」夜里已改挂 entry-domain，但开着的老会话登记的是首轮快照，仍每轮调一次判定模型
    const DOMAIN: ActiveRule = { topicId: "t-dom", ruleId: modelRuleId("t-dom"), statement: "验收和所有对外链接一律使用备用域名，不要使用主域名。", topic: "对外的备用域名", title: "入口链接只能用备用域名", spec: { node: "turn-end", scope: "回复里给了入口链接时检查", criteria: "链接用备用域名", feedback: "换成备用域名" } };
    mgr.setPublicMemoryProvider(() => ({ text: "【平台公共记忆】\n强约束：\n- 验收和所有对外链接一律使用备用域名。", count: 1, rules: [DOMAIN] }));
    const seen: string[] = [];
    mgr.setModelRuleJudge(async ({ rule }) => { seen.push(rule.ruleId); return { applies: true, pass: true }; });
    const pid = await start();
    const LINK = "入口：https://console.example.com";
    const passedTitles = () => mgr.store.events(pid).filter((e) => e.enforcement?.phase === "passed").map((e) => e.enforcement!.rules[0]!.ruleId);
    const next = async (n: number) => {
      await mgr.sendTurn(pid, { idempotencyKey: `enf-latest-${n}`, prompt: "继续", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
      await until(() => driver.turns.length === n + 1, 12000);
      say(n, LINK);
      driver.turns[n]!.finish({ status: "completed" });
      await until(() => passedTitles().length === n + 1, 12000);
    };
    say(0, LINK);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => passedTitles().length === 1, 12000);
    expect(seen).toEqual(["model:t-dom"]);   // 没装查询：照登记的模型规则查

    // 记忆库里这条现在挂的是代码规则
    let latest: Map<string, ActiveRule | null> | null = new Map([["t-dom", { topicId: "t-dom", ruleId: "entry-domain", statement: DOMAIN.statement, topic: DOMAIN.topic }]]);
    const asked: string[][] = [];
    (mgr as unknown as { setPublicMemoryRuleResolver?: (fn: (ids: readonly string[]) => Map<string, ActiveRule | null> | null) => void }).setPublicMemoryRuleResolver?.((ids) => { asked.push([...ids]); return latest; });
    await next(1);
    expect(seen).toEqual(["model:t-dom"]);   // 第 2 轮不再调判定模型
    expect(passedTitles()).toEqual(["model:t-dom", "entry-domain"]);
    expect(asked.at(-1)).toEqual(["t-dom"]);   // 只问登记过的条目，后来新增的强约束不追加

    // 记忆库读不到、或找不到这个编号（主题合并换了编号）：照登记时的查，不漏检
    latest = null;
    await next(2);
    latest = new Map();
    await next(3);
    expect(seen).toEqual(["model:t-dom", "model:t-dom", "model:t-dom"]);

    // 这条记忆已经不是带规则的强约束（改成软约束）：老会话也不再查
    latest = new Map([["t-dom", null]]);
    await mgr.sendTurn(pid, { idempotencyKey: "enf-latest-4", prompt: "继续", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 5, 12000);
    say(4, LINK);
    driver.turns[4]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(pid)!.turns.at(-1)?.status === "completed" && !mgr.store.binding(pid)!.turns.at(-1)?.completionPending, 12000);
    await tick(300);
    expect(seen).toHaveLength(3);
    expect(passedTitles()).toHaveLength(4);
  }, 60000);

  it("按功能事实核对（原生 App 发布）：改了 apps/android 但发布目录没推进 → 不通过并把事实交给判定模型；补发布后 release.json 前进 → 通过", async () => {
    const APK: ActiveRule = { topicId: "t-apk", ruleId: modelRuleId("t-apk"), statement: "涉及原生 App，部署就包含 App 的发布。", topic: "原生 App 发布", title: "原生 App 改动要推进到发布", spec: { node: "turn-end", scope: "facts.changed-files 含 apps/android/ 文件才检查", criteria: "facts.android-release.changed 必须为 true", feedback: "运行打包发布脚本，让 release.json 推进", probes: ["changed-files", "android-release"] } };
    mgr.setPublicMemoryProvider(() => ({ text: "【平台公共记忆】\n强约束：\n- 涉及原生 App，部署就包含 App 的发布。", count: 1, rules: [APK] }));
    let release: { versionCode: number } | null = { versionCode: 41 };
    mgr.setEvidenceReaders({ "android-release": async () => release });
    const seen: Array<Record<string, unknown> | undefined> = [];
    mgr.setModelRuleJudge(async ({ evidence }) => {
      seen.push(evidence.facts);
      const rel = evidence.facts?.["android-release"] as { changed?: boolean } | undefined;
      const touched = ((evidence.facts?.["changed-files"] as string[] | null) ?? []).some((f) => f.startsWith("apps/android/"));
      if (!touched) return { applies: false, pass: true };
      return rel?.changed === true ? { applies: true, pass: true } : { applies: true, pass: false, problem: "改了 apps/android，但发布目录 release.json 没有推进（versionCode 仍是 41）", fix: "1. 运行打包发布脚本" };
    });
    // 真实 git 工作区：回合里写 apps/android 下的文件（不经过任何工具事件）
    execFileSync("git", ["init", "-q"], { cwd: ws }); execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-qm", "init"], { cwd: ws });
    const pid = await start();
    mkdirSync(join(ws, "apps/android/app"), { recursive: true }); writeFileSync(join(ws, "apps/android/app/Main.kt"), "// changed");
    say(0, "原生 App 已改好，APK 已发布。");   // 回复里「说了已发布」，但事实上发布目录没动
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 2, 15000);
    expect(driver.turns[1]!.args.prompt).toContain("release.json 没有推进");
    expect(seen[0]).toMatchObject({ "changed-files": ["apps/android/app/Main.kt"], "android-release": { before: { versionCode: 41 }, after: { versionCode: 41 }, changed: false } });
    // 补救回合：真的发布了（release.json 前进），回复不用再强调
    release = { versionCode: 42 };
    say(1, "已重新打包并发布。");
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => mgr.store.events(pid).some((e) => e.enforcement?.phase === "passed"), 15000);
    expect(seen[1]).toMatchObject({ "changed-files": ["apps/android/app/Main.kt"], "android-release": { before: { versionCode: 41 }, after: { versionCode: 42 }, changed: true } });
    expect(driver.turns).toHaveLength(2);
  }, 60000);

  it("连续没做到：最多自动提醒 2 次，之后停下并告知，不再发消息", async () => {
    const pid = await start();
    say(0, "已改好。", true);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 2, 12000);
    say(1, "还是没图");
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 3, 12000);
    say(2, "仍然没图");
    driver.turns[2]!.finish({ status: "completed" });
    await until(() => mgr.store.events(pid).some((e) => e.text?.startsWith("强约束检查仍未通过")), 12000);
    await tick(300);
    expect(driver.turns).toHaveLength(3);
    expect((await mgr.injections(pid)).checks.map((c) => c.phase)).toEqual(["failed", "failed", "exhausted"]);
  }, 45000);

  it("记忆 harness 台账的观察点：注入带轮次与条目，每次检查给出每条登记规则的结果和平台随后的动作", async () => {
    type Checked = Parameters<NonNullable<NonNullable<Parameters<RuntimeSessionManager["setPublicMemoryObserver"]>[0]>["checked"]>>[0];
    const injected: unknown[] = [], checked: Checked[] = [];
    mgr.setPublicMemoryProvider(() => ({ text: "【平台公共记忆】\n强约束：\n- 界面改动后用表格对照改前改后截图。", count: 1, onDemand: 3, rules: [RULE], topicIds: ["t-1", "t-2"] }));
    mgr.setPublicMemoryObserver({ injected: (c) => { injected.push(c); }, checked: (c) => { checked.push(c); } });
    const pid = await start();
    expect(injected).toEqual([{ platformSessionId: pid, runtimeKind: "codex", turnNo: 1, kind: "first", topicIds: ["t-1", "t-2"], ruleIds: ["ui-change-screenshot-table"], onDemand: 3 }]);
    // 第 1 轮改了界面没给对照表 → 不通过并打回；平台自己加的截图来源检查这一轮不适用
    say(0, "已改好。", true);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 2, 12000);
    expect(checked).toHaveLength(1);
    expect(checked[0]).toMatchObject({ platformSessionId: pid, runtimeKind: "codex", turnNo: 1, since: 1, attempt: 0, action: "feedback" });
    expect(checked[0]!.results).toEqual([
      { topicId: "t-1", ruleId: "ui-change-screenshot-table", by: "code", o: "fail", note: expect.stringContaining("截图对照表") },
      { topicId: "platform-browser", ruleId: "platform-screenshot-provenance", by: "code", o: "na" }
    ]);
    // 第 2 轮补上 → 通过；同一条补救链（since 相同），attempt 递增
    say(1, TABLE);
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => checked.length === 2, 12000);
    expect(checked[1]).toMatchObject({ turnNo: 2, since: 1, attempt: 1, action: "pass" });
    expect(checked[1]!.results[0]).toEqual({ topicId: "t-1", ruleId: "ui-change-screenshot-table", by: "code", o: "pass" });
    // 观察者抛错不影响会话
    mgr.setPublicMemoryObserver({ checked: () => { throw new Error("ledger down"); } });
    await mgr.sendTurn(pid, { idempotencyKey: "enf-obs-3", prompt: "再看一眼", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 3, 12000);
    say(2, "看过了，没问题。");
    driver.turns[2]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(pid)!.turns.at(-1)?.status === "completed" && mgr.store.binding(pid)!.turns.length === 3, 12000);
  }, 45000);

  it("记忆 harness 台账的观察点：这一轮没有适用的规则也留一次检查记录（none），每条规则都是不适用", async () => {
    const seen: Array<{ action: string; o: string[] }> = [];
    mgr.setPublicMemoryObserver({ checked: (c) => { seen.push({ action: c.action, o: c.results.map((r) => r.o) }); } });
    await start();
    say(0, "这个问题的答案是 42。");
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => seen.length === 1, 12000);
    expect(seen).toEqual([{ action: "none", o: ["na", "na"] }]);
  }, 30000);

  it("记忆 harness 台账的观察点：提醒次数用完记 exhausted", async () => {
    const actions: string[] = [];
    mgr.setPublicMemoryObserver({ checked: (c) => { actions.push(`${c.turnNo}:${c.attempt}:${c.action}`); } });
    await start();
    say(0, "已改好。", true);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 2, 12000);
    say(1, "还是没图");
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 3, 12000);
    say(2, "仍然没图");
    driver.turns[2]!.finish({ status: "completed" });
    await until(() => actions.length === 3, 12000);
    expect(actions).toEqual(["1:0:feedback", "2:1:feedback", "3:2:exhausted"]);
  }, 45000);

  it("第一次就做到了：也留一条「通过」的校验记录（卡片里看得到平台检查过）", async () => {
    const pid = await start();
    say(0, TABLE, true);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.events(pid).some((e) => e.enforcement?.phase === "passed"), 12000);
    expect((await mgr.injections(pid)).checks.map((c) => [c.phase, c.attempt, c.notice])).toEqual([["passed", 0, "强约束检查通过：「界面汇报」"]]);
    await tick(300);
    expect(driver.turns).toHaveLength(1);
  }, 30000);

  describe("按结果取证（真实 git 工作区，改文件不经过任何工具事件）", () => {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ws, stdio: "pipe" });
    const put = (rel: string, text: string) => { mkdirSync(join(ws, rel, ".."), { recursive: true }); writeFileSync(join(ws, rel), text); };
    beforeEach(() => { git("init", "-q"); put("README.md", "x"); git("add", "-A"); git("commit", "-q", "-m", "init"); });

    it("模型用脚本直接写前端文件（没有 Edit 事件）：照样检查，反馈里点出文件", async () => {
      const pid = await start();
      put("apps/demo/js/app.js", "console.log(1)");
      say(0, "已完善。");
      driver.turns[0]!.finish({ status: "completed" });
      await until(() => driver.turns.length === 2, 12000);
      expect(driver.turns[1]!.args.prompt).toContain(ENFORCEMENT_PROMPT_MARK);
      expect(driver.turns[1]!.args.prompt).toContain("apps/demo/js/app.js");
      // 宿主已注入对照表：补齐并保留宿主表格里的图片行 → 补救链通过
      const hostImages = [...driver.turns[1]!.args.prompt.matchAll(/!\[[^\]]*\]\(([^)]+\.png)\)/g)].map((m) => m[1]!);
      expect(hostImages.length).toBeGreaterThanOrEqual(2);
      expect(mgr.store.binding(pid)!.outbox ?? []).toHaveLength(0); // 补救消息接管补送，不再排一份重复消息
      say(1, `${TABLE}\n${hostImages.map((p) => `![宿主证据](${p})`).join(" ")}`);
      driver.turns[1]!.finish({ status: "completed" });
      await until(() => mgr.store.events(pid).some((e) => e.enforcement?.phase === "passed"), 12000);
      // 新一轮只改其他文件时，不把前面旧轮次的宿主证据表带进本轮校验
      expect(turnEvidence(mgr.store.events(pid), 3, 3).hostEvidence).toBeUndefined();
    }, 30000);

    it("本回合在工作区里提交了前端文件：同样算改过", async () => {
      await start();
      put("apps/demo/styles.css", "a{}");
      git("add", "-A"); git("commit", "-q", "-m", "ui");
      say(0, "已提交。");
      driver.turns[0]!.finish({ status: "completed" });
      await until(() => driver.turns.length === 2, 12000);
      expect(driver.turns[1]!.args.prompt).toContain("apps/demo/styles.css");
    }, 30000);

    it("开始前就有的未提交改动、本回合没再动：不检查", async () => {
      put("apps/demo/js/app.js", "old");
      await start();
      say(0, "只是回答问题");
      driver.turns[0]!.finish({ status: "completed" });
      await tick(2200);
      expect(driver.turns).toHaveLength(1);
    }, 15000);

    it("本回合只改了测试 / 文档 / 截图：不检查", async () => {
      await start();
      put("apps/demo/test/app.test.ts", "x"); put("docs/design/a/index.html", "<p>"); put("docs/design/a/shot.png", "png");
      say(0, "补了测试。");
      driver.turns[0]!.finish({ status: "completed" });
      await tick(2200);
      expect(driver.turns).toHaveLength(1);
    }, 15000);
  });

  it("本回合没改前端文件：不检查", async () => {
    await start();
    say(0, "只是回答问题");
    driver.turns[0]!.finish({ status: "completed" });
    await tick(2200);
    expect(driver.turns).toHaveLength(1);
  }, 10000);

  it("改界面的那一轮被额度中断：接续轮没改文件，汇报没带图也要被检查并反馈", async () => {
    const pid = await start();
    say(0, "截图已生成", true);
    driver.turns[0]!.finish({ status: "interrupted" });
    await tick(2200);
    expect(driver.turns).toHaveLength(1);
    expect(mgr.store.events(pid).some((e) => e.enforcement)).toBe(false);
    await mgr.sendTurn(pid, { idempotencyKey: "enf-resume-turn-1", prompt: "继续", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    say(1, "核对完毕，截图在 evidence/ 目录");
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 3, 12000);
    expect(driver.turns[2]!.args.prompt).toContain(ENFORCEMENT_PROMPT_MARK);
    expect(driver.turns[2]!.args.prompt).toContain("memory-public.js");
    expect((await mgr.injections(pid)).checks.map((c) => [c.phase, c.turnNo])).toEqual([["failed", 2]]);
  }, 45000);

  it("改过界面的会话里，后面一轮没改界面：留一条「未检查」记录，不发反馈", async () => {
    const pid = await start();
    say(0, TABLE, true);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.events(pid).some((e) => e.enforcement?.phase === "passed"), 12000);
    await mgr.sendTurn(pid, { idempotencyKey: "enf-next-turn-1", prompt: "再问一个问题", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    say(1, "只是回答问题");
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => mgr.store.events(pid).some((e) => e.enforcement?.phase === "skipped"), 12000);
    const page = await mgr.injections(pid);
    expect(page.checks.map((c) => [c.phase, c.turnNo])).toEqual([["passed", 1], ["skipped", 2]]);
    expect(page.checks[1]!.notice).toContain("强约束未检查：「界面汇报」");
    expect(page.checks[1]!.rules[0]!.note).toContain("没有改界面文件");
    await tick(300);
    expect(driver.turns).toHaveLength(2);
  }, 30000);

  it("观察期（observe）：不通过只记账、不续发、不标红门禁；转正（enforce）后立即打回", async () => {
    const obsRule: ActiveRule = { ...RULE, mode: "observe" };
    let current: ActiveRule = obsRule;
    mgr.setPublicMemoryProvider(() => ({ text: "【平台公共记忆】\n- 界面改动后用表格对照改前改后截图。", count: 1, rules: [obsRule] }));
    mgr.setPublicMemoryRuleResolver(() => new Map([[RULE.topicId, current]]));
    const checked: Array<{ turnNo: number; action: string; mode?: string; o?: string }> = [];
    mgr.setPublicMemoryObserver({
      checked: (c) => {
        const hit = c.results.find((r) => r.topicId === RULE.topicId);
        checked.push({ turnNo: c.turnNo, action: c.action, mode: hit?.mode, o: hit?.o });
      }
    });
    const pid = await start();
    say(0, "已改好样式。", true);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => checked.length === 1, 12000);
    await tick(500);
    // 观察期不打回（没有第 2 轮）、不在会话里发强约束未通过通知，但台账记了 action=observe、o=fail、mode=observe
    expect(driver.turns).toHaveLength(1);
    expect(mgr.store.events(pid).some((e) => e.enforcement)).toBe(false);
    expect(checked[0]).toEqual({ turnNo: 1, action: "observe", mode: "observe", o: "fail" });

    // 转正后下一轮不通过立即打回
    current = { ...RULE, mode: "enforce" };
    await mgr.sendTurn(pid, { idempotencyKey: "enf-promote-1", prompt: "再改一下样式", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2, 12000);
    say(1, "又改好了。", true);
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => driver.turns.length === 3, 12000);
    expect(driver.turns[2]!.args.prompt).toContain(ENFORCEMENT_PROMPT_MARK);
    expect(checked.at(-1)).toMatchObject({ turnNo: 2, action: "feedback", o: "fail" });
  }, 45000);
});

describe("2B 规则救回：截图对照表与北京时间误报修复", () => {
  const shotRule = enforcementRule("ui-change-screenshot-table")!;
  const bjRule = enforcementRule("beijing-time")!;

  it("ui-change-screenshot-table：排除 .design/ 手册页与纯 version-web-assets 版本号变动；支持反引号截图路径与新页面多行表格", () => {
    // 1. .design/handbook.html 不算前端界面改动
    expect(shotRule.applies({ assistantText: "更新设计手册", editInputs: ["apps/web/.design/handbook.html", "apps/word-detective/.design/handbook.html"] })).toBe(false);
    // 2. 仅运行 version-web-assets 改动 index.html 不算界面改动；直接改 index.html 仍检查
    expect(shotRule.applies({ assistantText: "更新资源版本号", editInputs: ["apps/web/public/index.html"], toolCalls: ["bash：node scripts/version-web-assets.mjs"] })).toBe(false);
    expect(shotRule.applies({ assistantText: "改了首页结构", editInputs: ["apps/web/public/index.html"], toolCalls: ["edit：apps/web/public/index.html"] })).toBe(true);
    // 3. 平台反引号截图路径：一行两图通过
    const backtickCompare = "| 维度 | 改前 | 改后 |\n| --- | --- | --- |\n| 手机浅色 | `.platform-browser/rt-1/before.png` | `.platform-browser/rt-1/after.png` |";
    expect(shotRule.check({ assistantText: backtickCompare, editInputs: ["apps/web/public/styles.css"] }).pass).toBe(true);
    // 4. 新页面无改前：标注「新页面」且表格至少 2 行带真实截图路径通过；普通修改单图仍不通过
    const newPageTable = "这是新页面，没有「改前」。\n| 画面 | 截图 | receiptId |\n| --- | --- | --- |\n| 手机浅色 | `.platform-browser/rt-1/a.png` | a |\n| 手机夜间 | `.platform-browser/rt-1/b.png` | b |";
    expect(shotRule.check({ assistantText: newPageTable, editInputs: ["apps/web/public/memory-harness.js"] }).pass).toBe(true);
    const oldPageSingle = "| 画面 | 截图 |\n| --- | --- |\n| 手机浅色 | `.platform-browser/rt-1/a.png` |\n| 手机夜间 | `.platform-browser/rt-1/b.png` |";
    expect(shotRule.check({ assistantText: oldPageSingle, editInputs: ["apps/web/public/styles.css"] }).pass).toBe(false);
    // 5. 宿主经源码反向引用链分析确认改动代码未挂载到任何页面（unmounted）：免除截图对照表检查并给出跳过说明
    const unmountedEv = {
      assistantText: "已完成未挂载 P0 组件。",
      editInputs: ["apps/web/public/a2ui-draft.js"],
      hostEvidenceSkipped: { unmounted: true, reason: "脚本未挂载到任何页面，无需截对照图" },
    };
    expect(shotRule.applies(unmountedEv)).toBe(false);
    expect(shotRule.skipNote?.(unmountedEv)).toContain("未挂载到任何页面");
    // 宿主通知不含图片行时不强绑 hostEvidence
    expect(hostEvidenceFrom([{ key: "ui-evidence:1", kind: "notice", turnNo: 1, text: "仅提供预览地址" } as ProjectedEvent], 1, 1)).toBeUndefined();
  });

  it("beijing-time：放行主时刻在前括号补充 UTC 的表格行与北京时间表头，真实违规仍精准拦下", () => {
    // 历史唯一误报（rt-c60bac34fb774825）：主时刻已是北京时间、括号里补 UTC
    const fpRow = "| 排队 | 登记 17:55:59 → 预发开始 18:06:25（09:55:59 → 10:06:25 UTC） | 约 10 分钟 |";
    expect(bjRule.applies({ assistantText: fpRow, editInputs: [] })).toBe(false);
    // 表头已写明北京时间时，括号里的补充不误报
    const tableWithHeader = "| 阶段 | 北京时间 |\n| --- | --- |\n| 预发 | 18:06（10:06 UTC） |";
    expect(bjRule.applies({ assistantText: tableWithHeader, editInputs: [] })).toBe(false);
    // 历史 5 条真实违规全部仍不通过
    for (const bad of [
      "任务记录里也有对应的记录：13:07:38（UTC）发送成功",
      "只花了 16s（10:16:18 到 10:16:35 UTC）",
      "直到 23:55（UTC；本机时间 11-12 15:55）它才第一次引用自己的 worktree 路径",
      "目前只有 1 条，下次运行在 2026-11-13 03:11 UTC"
    ]) {
      expect(bjRule.applies({ assistantText: bad, editInputs: [] }), bad).toBe(true);
      expect(bjRule.check({ assistantText: bad, editInputs: [] }).pass, bad).toBe(false);
    }
  });
});
