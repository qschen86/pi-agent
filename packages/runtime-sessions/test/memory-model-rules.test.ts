import { describe, expect, it } from "vitest";
import { beforeAfterFact, isProbeId, PROBE_CATALOG, readProbeStates } from "../src/memory-probes.js";
import { composeFeedback, factPreconditionUnmet, isModelRule, probeIdsOf, modelRuleId, runModelRules, runRules, ruleTitleOf, shouldRunModelRule, turnEvidence, type ActiveRule, type TurnEvidence } from "../src/memory-enforcement.js";
import * as enforcement from "../src/memory-enforcement.js";
import type { ProjectedEvent } from "../src/types.js";

/** DeepSeek 写的规则（模型判定）：没有对应代码，会话每轮结束由判定模型按四要素核对。 */
const SPEC = { node: "turn-end" as const, scope: "本回合有部署命令才检查", criteria: "部署前要有用户确认", feedback: "先停下，等用户确认后再部署" };
const MODEL: ActiveRule = { topicId: "t1", ruleId: modelRuleId("t1"), statement: "部署前必须确认。", topic: "部署确认", title: "部署前先确认", spec: SPEC };
const CODE: ActiveRule = { topicId: "t2", ruleId: "beijing-time", statement: "时间以北京时间为主。", topic: "时间" };
const EV: TurnEvidence = { assistantText: "已部署。", editInputs: [] };

describe("模型判定的规则", () => {
  it("登记的规则由谁判：有代码规则 → 代码；只有四要素 → 模型；规则名优先代码，其次 DeepSeek 写的标题", () => {
    expect(isModelRule(MODEL)).toBe(true);
    expect(isModelRule(CODE)).toBe(false);
    expect(isModelRule({ ...MODEL, ruleId: "ui-change-screenshot-table" })).toBe(false);
    expect(ruleTitleOf(MODEL)).toBe("部署前先确认");
    expect(ruleTitleOf(CODE)).toBe("对外的时间表达默认用北京时间（UTC+8）");
    expect(ruleTitleOf({ ruleId: "model:x" })).toBe("model:x");
  });
  it("同步的代码规则跳过模型规则（不会因为找不到代码规则就当通过 / 失败）", () => {
    const r = runRules([MODEL], EV);
    expect(r).toEqual({ failed: [], passed: [], skipped: [] });
  });
  it("不通过 / 通过 / 不在范围内（放行不留痕）/ 判定失败（放行并留「未检查」）", async () => {
    const calls: string[] = [];
    const judge = async ({ rule }: { rule: ActiveRule; evidence: TurnEvidence }) => {
      calls.push(rule.topicId);
      return rule.topicId === "bad" ? { applies: true, pass: false, problem: "没确认就部署了", fix: "1. 先停下" }
        : rule.topicId === "ok" ? { applies: true, pass: true }
        : rule.topicId === "na" ? { applies: false, pass: true }
        : rule.topicId === "boom" ? (() => { throw new Error("挂了"); })() : null;
    };
    const mk = (id: string): ActiveRule => ({ ...MODEL, topicId: id, ruleId: modelRuleId(id) });
    const r = await runModelRules([mk("bad"), mk("ok"), mk("na"), mk("boom"), mk("nul"), CODE], EV, judge);
    expect(calls.sort()).toEqual(["bad", "boom", "na", "nul", "ok"]);   // 代码规则不走模型
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toMatchObject({ title: "部署前先确认", problem: "没确认就部署了", fix: "1. 先停下" });
    expect(r.passed.map((a) => a.topicId)).toEqual(["ok"]);
    expect(r.skipped.map((x) => x.rule.topicId).sort()).toEqual(["boom", "nul"]);
  });
  it("判不通过但没写改法：用规则里「结果反馈」兜底；反馈消息引用记忆原句和规则名", async () => {
    const r = await runModelRules([MODEL], EV, async () => ({ applies: true, pass: false, problem: "没确认" }));
    expect(r.failed[0]!.fix).toBe(SPEC.feedback);
    const text = composeFeedback(r.failed, 0);
    expect(text).toContain("记忆「部署确认」：部署前必须确认。");
    expect(text).toContain("检查项：部署前先确认");
    expect(text).toContain("没确认");
  });
  it("取证：本回合的工具调用（工具名：输入，截断）交给模型规则，只取本回合、最多 40 条", () => {
    const ev = (key: string, turnNo: number, extra: Partial<ProjectedEvent>): ProjectedEvent => ({ key, turnNo, kind: "tool", ...extra } as ProjectedEvent);
    const events = [
      ev("a", 1, { tool: { name: "Bash", input: "echo 旧回合" } as never }),
      ...Array.from({ length: 45 }, (_, i) => ev(`b${i}`, 2, { tool: { name: "Bash", input: i === 0 ? `deploy\n  --x ${"y".repeat(400)}` : `ls ${i}` } as never }))
    ];
    const out = turnEvidence(events, 2).toolCalls!;
    expect(out).toHaveLength(40);
    expect(out[0]!.startsWith("Bash：deploy --x y")).toBe(true);
    expect(out[0]!.length).toBeLessThanOrEqual(310);
    expect(out.join("\n")).not.toContain("旧回合");
  });
  it("取证：工具调用带输出末尾（判定模型能看到命令真的跑出了什么）", () => {
    const ev = [
      { key: "a", turnNo: 1, kind: "tool", tool: { name: "Bash", input: "node package-release.mjs", output: `${"x".repeat(500)}\n发布完成 versionCode=42` } },
      { key: "b", turnNo: 1, kind: "tool", tool: { name: "Read", input: "a.ts" } }
    ] as unknown as ProjectedEvent[];
    const out = turnEvidence(ev, 1).toolCalls!;
    expect(out[0]).toContain("⇒ ");
    expect(out[0]).toContain("发布完成 versionCode=42");
    expect(out[0]!.length).toBeLessThan(300);
    expect(out[1]).toBe("Read：a.ts");
  });
});

describe("取证项（功能事实）", () => {
  it("目录：6 项功能事实取证项；规则用到的取证项按登记的规则汇总（去重，代码规则声明的 probes 一并计入）", () => {
    expect(PROBE_CATALOG.map((p) => p.id)).toEqual(["changed-files", "android-release", "live-deploy", "platform-screenshot", "deploy-request", "user-confirmation"]);
    expect(isProbeId("android-release")).toBe(true);
    expect(isProbeId("platform-screenshot")).toBe(true);
    expect(isProbeId("deploy-request")).toBe(true);
    expect(isProbeId("user-confirmation")).toBe(true);
    expect(isProbeId("nope")).toBe(false);
    const a: ActiveRule = { ...MODEL, spec: { ...SPEC, probes: ["changed-files", "android-release"] } };
    const b: ActiveRule = { ...MODEL, topicId: "t3", ruleId: modelRuleId("t3"), spec: { ...SPEC, probes: ["android-release"] } };
    const codeWithProbe: ActiveRule = { topicId: "t4", ruleId: "page-acceptance-screenshot", topic: "页面验收", statement: "验收用平台工具" };
    expect(probeIdsOf([a, b, CODE, MODEL])).toEqual(["changed-files", "android-release"]);
    expect(probeIdsOf([a, codeWithProbe])).toEqual(["changed-files", "android-release", "platform-screenshot"]);
  });
  it("前后对比：有基线才下结论；没基线不给 changed", () => {
    expect(beforeAfterFact({ versionCode: 41 }, { versionCode: 42 }, true)).toEqual({ before: { versionCode: 41 }, after: { versionCode: 42 }, changed: true });
    expect(beforeAfterFact({ versionCode: 41 }, { versionCode: 41 }, true)).toMatchObject({ changed: false });
    expect(beforeAfterFact(undefined, { versionCode: 41 }, false)).not.toHaveProperty("changed");
    expect(beforeAfterFact(undefined, { versionCode: 1 }, true)).toMatchObject({ before: null, changed: true });
  });
  it("读取：失败的项没有事实、不影响别的项；超时不卡住", async () => {
    const out = await readProbeStates(["android-release", "live-deploy", "changed-files"], {
      "android-release": async () => ({ versionCode: 1 }), "live-deploy": async () => { throw new Error("boom"); }
    });
    expect(out).toEqual({ "android-release": { versionCode: 1 } });
    const slow = await readProbeStates(["live-deploy"], { "live-deploy": () => new Promise(() => {}) }, 30);
    expect(slow).toEqual({});
  });

  it("前置过滤：无关排障轮次跳过带领域探针的模型判定，命中相关信号或纯回复规则照常调用", async () => {
    const androidRule: ActiveRule = { ...MODEL, topicId: "ta", ruleId: modelRuleId("ta"), spec: { ...SPEC, probes: ["changed-files", "android-release"] } };
    const deployRule: ActiveRule = { ...MODEL, topicId: "td", ruleId: modelRuleId("td"), spec: { ...SPEC, probes: ["live-deploy"] } };
    const unrelated: TurnEvidence = { assistantText: "查完日志了，是超时导致的。", editInputs: [], toolCalls: ["Read：server.ts"], facts: { "changed-files": [], "android-release": { changed: false }, "live-deploy": { changed: false } } };
    expect(shouldRunModelRule(androidRule, unrelated)).toBe(false);
    expect(shouldRunModelRule(deployRule, unrelated)).toBe(false);
    expect(shouldRunModelRule(MODEL, unrelated)).toBe(true);
    const androidTouched: TurnEvidence = { ...unrelated, facts: { ...unrelated.facts, "changed-files": ["apps/android/app/build.gradle.kts"] } };
    expect(shouldRunModelRule(androidRule, androidTouched)).toBe(true);
    expect(shouldRunModelRule(deployRule, androidTouched)).toBe(false);
    const deployed: TurnEvidence = { ...unrelated, assistantText: "已部署上线，更新源已同步。" };
    expect(shouldRunModelRule(deployRule, deployed)).toBe(true);

    const called: string[] = [];
    await runModelRules([androidRule, deployRule, MODEL], unrelated, async ({ rule }) => { called.push(rule.topicId); return { applies: false, pass: true }; });
    expect(called).toEqual(["t1"]);
  });

  it("事实前提：规则范围写明「仅当 facts.live-deploy.changed = true 才检查」，本回合读到没有部署 ⇒ 回复里提到「部署」也不调判定模型", async () => {
    // 线上「更新源」规则的范围原文（2026-12-12）：几乎每条回复的推荐选项里都有「部署」，旧预筛只看措辞，约 86% 的回合照调模型
    const scope = "· 仅当本回合确实发生了线上部署（facts.live-deploy.changed = true）时才检查；本轮没有新部署即放行。\n· 只有 facts.changed-files 中出现 apps/android/ 下的原生工程文件时才要求更新源推进；纯网页前端的线上部署与更新源无关，放行。\n· live-deploy、android-release、changed-files 任一为 null 时视为证据不足，放行。";
    const rule: ActiveRule = { ...MODEL, topicId: "tu", ruleId: modelRuleId("tu"), spec: { ...SPEC, scope, criteria: "触发条件成立时 facts.android-release.changed 必须为 true", probes: ["live-deploy", "android-release", "changed-files"] } };
    const noDeploy = { before: { commit: "aaa" }, after: { commit: "aaa" }, changed: false };
    const mentions: TurnEvidence = { assistantText: "排查完了，是预筛没生效。\n推荐：1. 部署 2. 归档会话", editInputs: [], toolCalls: ["Read：scripts/deploy-gui.sh"], facts: { "changed-files": ["apps/web/src/server.ts"], "android-release": { before: null, after: null, changed: false }, "live-deploy": noDeploy } };
    expect(shouldRunModelRule(rule, mentions)).toBe(false);
    // 本回合真的有提交上线 → 照常检查
    expect(shouldRunModelRule(rule, { ...mentions, facts: { ...mentions.facts, "live-deploy": { ...noDeploy, after: { commit: "bbb" }, changed: true } } })).toBe(true);
    // 没读到（没有回合开始时的基线 / 读取失败）→ 不下结论，照旧按措辞信号检查
    expect(shouldRunModelRule(rule, { ...mentions, facts: { ...mentions.facts, "live-deploy": { after: { commit: "aaa" }, note: "没有回合开始时的状态" } } })).toBe(true);
    expect(shouldRunModelRule(rule, { ...mentions, facts: { "changed-files": [] } })).toBe(true);
    // 没写事实前提的规则（如「说已部署但其实没上线」这类要在 changed=false 时查的）不受影响
    const claim: ActiveRule = { ...rule, spec: { ...rule.spec!, scope: "回复里说已经部署上线时检查", probes: ["live-deploy"] } };
    expect(shouldRunModelRule(claim, mentions)).toBe(true);
    // criteria 里的同样写法是断言不是前提；「或」连着的多项事实要全部为 false 才放行
    expect(shouldRunModelRule({ ...claim, spec: { ...claim.spec!, criteria: "仅当 facts.live-deploy.changed = true 才算通过" } }, mentions)).toBe(true);
    const either = "仅当 facts.live-deploy.changed = true 或 facts.android-release.changed = true 时才检查";
    expect(factPreconditionUnmet(either, { "live-deploy": noDeploy, "android-release": { changed: true } })).toBe(false);
    expect(factPreconditionUnmet(either, { "live-deploy": noDeploy, "android-release": { changed: false } })).toBe(true);
    expect(factPreconditionUnmet(either, { "live-deploy": noDeploy })).toBe(false);
    expect(factPreconditionUnmet("facts.live-deploy.changed = true 的情形不算违反", { "live-deploy": noDeploy })).toBe(false);

    const called: string[] = [];
    await runModelRules([rule], mentions, async ({ rule: r }) => { called.push(r.topicId); return { applies: false, pass: true }; });
    expect(called).toEqual([]);
  });

  it("v4.33 触发词：纯回复规则带触发词时，回复 / 工具 / 改动文件里都没出现就不调判定模型；出现（不分大小写）才调", async () => {
    const apk: ActiveRule = { ...MODEL, topicId: "tk", ruleId: modelRuleId("tk"), spec: { ...SPEC, trigger: ["APK", "安装包"] } };
    const plain: TurnEvidence = { assistantText: "查完日志了，是超时导致的。", editInputs: [], toolCalls: ["Read：server.ts"] };
    expect(shouldRunModelRule(apk, plain)).toBe(false);
    expect(shouldRunModelRule(apk, { ...plain, assistantText: "新的 apk 已经构建好" })).toBe(true);
    expect(shouldRunModelRule(apk, { ...plain, toolCalls: ["Bash：ls 安装包目录"] })).toBe(true);
    expect(shouldRunModelRule(apk, { ...plain, facts: { "changed-files": ["dist/app-release.APK"] } })).toBe(true);
    expect(shouldRunModelRule({ ...apk, spec: { ...SPEC, trigger: [" ", ""] } }, plain)).toBe(true);   // 空触发词 = 没有触发词，照旧检查
    const called: string[] = [];
    await runModelRules([apk, MODEL], plain, async ({ rule }) => { called.push(rule.topicId); return { applies: false, pass: true }; });
    expect(called).toEqual(["t1"]);
  });

  it("安卓发布关键词当触发词：讲安卓 / APK 发布的规则文字才给这组词；带上后，普通回合（推荐选项里有「部署」）不调判定模型，提到 APK / 安装包 / 改了 apps/android 才调", () => {
    const forRule = (enforcement as { androidReleaseTriggerFor?: (text: string) => string[] | null }).androidReleaseTriggerFor;
    const words = forRule?.("原生 App 发布：不得直接交付 APK 文件\n仅当本回合涉及原生 App 时才检查") ?? [];
    expect(words).toEqual(expect.arrayContaining(["apk", "安装包", "安卓", "发版"]));
    expect(forRule?.("页面排布：用线框图不用层级\n回复里出现页面区块排布时检查")).toBeNull();
    const apk: ActiveRule = { ...MODEL, topicId: "ta", ruleId: modelRuleId("ta"), spec: { ...SPEC, trigger: words } };
    const plain: TurnEvidence = { assistantText: "查完了，是预筛没生效。\n推荐选项：1. 部署 2. 归档会话", editInputs: [], toolCalls: ["Read：scripts/deploy-gui.sh"], facts: { "changed-files": ["apps/web/src/server.ts"] } };
    expect(shouldRunModelRule(apk, plain)).toBe(false);
    expect(shouldRunModelRule(apk, { ...plain, assistantText: "APK 已生成：dist/app-release.apk" })).toBe(true);
    expect(shouldRunModelRule(apk, { ...plain, assistantText: "安装包发你了" })).toBe(true);
    expect(shouldRunModelRule(apk, { ...plain, facts: { "changed-files": ["apps/android/app/build.gradle"] } })).toBe(true);
  });

  it("第三步 3A 新取证项：platform-screenshot / deploy-request / user-confirmation 提取、上下文透传与零成本预筛", async () => {
    const probes = await import("../src/memory-probes.js");
    expect(probes.PROBE_IDS).toEqual(expect.arrayContaining(["platform-screenshot", "deploy-request", "user-confirmation"]));

    // 1. readProbeStates 透传 ProbeContext 给会话级 reader
    let seenSession: string | undefined;
    const states = await probes.readProbeStates(["deploy-request"], {
      "deploy-request": async (ctx) => { seenSession = ctx?.sessionId; return { queued: [{ id: "q1", sha: "abc1234", requestedAt: "2026-12-14T00:00:00Z" }], latest: null }; }
    }, 1000, { sessionId: "rt-s1", turnNo: 2, since: 2 });
    expect(seenSession).toBe("rt-s1");
    expect(states["deploy-request"]).toMatchObject({ queued: [{ id: "q1" }], latest: null });

    // 2. extractPlatformScreenshotFact 检测手写脚本绕过与放行既有回归测试
    const evBase = { seq: 1, recordedAt: "2026-12-14T01:00:00Z", parserVersion: "1", availability: "recorded" as const };
    const psBad = probes.extractPlatformScreenshotFact({
      text: "已完成页面验收",
      sessionId: "rt-s1",
      workspace: "/tmp/ws",
      since: 1,
      turnNo: 1,
      events: [
        { ...evBase, key: "t1", kind: "tool", source: "stream", turnNo: 1, tool: { name: "Bash", input: "node -e \"const {chromium}=require('playwright'); page.screenshot({path:'a.png'})\"", status: "completed" } },
        { ...evBase, seq: 2, key: "t2", kind: "tool", source: "stream", turnNo: 1, tool: { name: "Bash", input: "npx vitest run apps/web/test/runtime-chat-browser.test.ts", status: "completed" } }
      ]
    });
    expect(psBad.bannedScriptCalls).toHaveLength(1);
    expect(psBad.bannedScriptCalls[0]).toContain("playwright");

    // 3. extractUserConfirmationFact 只认 origin.kind === 'user'，排除平台自动消息与否定语境
    const ucNeg = probes.extractUserConfirmationFact({
      turnNo: 3,
      turns: [
        { turnNo: 1, origin: { kind: "user", producer: "web.user" } as never, startedAt: "2026-12-14T01:00:00Z" },
        { turnNo: 2, origin: { kind: "platform", producer: "harness.auto" } as never, startedAt: "2026-12-14T01:05:00Z" },
        { turnNo: 3, origin: { kind: "user", producer: "web.user" } as never, startedAt: "2026-12-14T01:10:00Z" }
      ],
      events: [
        { ...evBase, seq: 1, key: "u1", kind: "message", role: "user", source: "stream", turnNo: 1, text: "先改代码，确认后再部署" },
        { ...evBase, seq: 2, key: "u2", kind: "message", role: "user", source: "stream", turnNo: 2, text: "确认部署（平台自动消息不应算数）" },
        { ...evBase, seq: 3, key: "u3", kind: "message", role: "user", source: "stream", turnNo: 3, text: "好的，请跑一下测试" }
      ]
    });
    expect(ucNeg.hasExplicitDeployConfirm).toBe(false);
    expect(ucNeg.recentUserMessages.map((m) => m.turnNo)).toEqual([3, 1]);

    const ucOk = probes.extractUserConfirmationFact({
      turnNo: 4,
      turns: [{ turnNo: 4, origin: { kind: "user", producer: "web.user" } as never, startedAt: "2026-12-14T01:20:00Z" }],
      events: [{ ...evBase, seq: 4, key: "u4", kind: "message", role: "user", source: "stream", turnNo: 4, text: "验收没问题，确认部署吧" }]
    });
    expect(ucOk.hasExplicitDeployConfirm).toBe(true);
    expect(ucOk.matchedTurnNo).toBe(4);

    // 4. extractRecentDeployNotice 识别部署成功/失败，遇到新的 deploy-start 截断
    expect(probes.extractRecentDeployNotice([
      { ...evBase, seq: 5, key: "platform:notice:deploy-1", kind: "notice", source: "platform", turnNo: 1, text: "[pi-agent 部署成功] 已上线 abc1234" }
    ], 2)).toBe("ok");
    expect(probes.extractRecentDeployNotice([
      { ...evBase, seq: 6, key: "platform:notice:deploy-1", kind: "notice", source: "platform", turnNo: 1, text: "[pi-agent 部署失败] 门禁未通过" }
    ], 2)).toBe("failed");

    // 5. shouldRunModelRule 对 3 个新取证项做零成本预筛
    const psRule: ActiveRule = { ...MODEL, topicId: "tps", ruleId: modelRuleId("tps"), spec: { ...SPEC, probes: ["platform-screenshot"] } };
    const plain: TurnEvidence = { assistantText: "这是一个纯文字配置说明。", editInputs: [], toolCalls: ["Read：config.json"], facts: { "platform-screenshot": { receipts: [], toolCalls: 0, bannedScriptCalls: [], unverifiedMentions: [] } } };
    expect(shouldRunModelRule(psRule, plain)).toBe(false);
    expect(shouldRunModelRule(psRule, { ...plain, facts: { "platform-screenshot": { receipts: [], toolCalls: 0, bannedScriptCalls: ["playwright screenshot"], unverifiedMentions: [] } } })).toBe(true);

    const drRule: ActiveRule = { ...MODEL, topicId: "tdr", ruleId: modelRuleId("tdr"), spec: { ...SPEC, probes: ["deploy-request"] } };
    expect(shouldRunModelRule(drRule, { ...plain, facts: { "deploy-request": { before: null, after: null, changed: false, recentNotice: null } } })).toBe(false);
    expect(shouldRunModelRule(drRule, { ...plain, facts: { "deploy-request": { before: null, after: null, changed: false, recentNotice: "ok" } } })).toBe(true);

    const ucRule: ActiveRule = { ...MODEL, topicId: "tuc", ruleId: modelRuleId("tuc"), spec: { ...SPEC, probes: ["user-confirmation"] } };
    expect(shouldRunModelRule(ucRule, { ...plain, facts: { "user-confirmation": { recentUserMessages: [], hasExplicitDeployConfirm: false, matchedQuote: null, matchedTurnNo: null, isAutoRetry: false } } })).toBe(false);
    expect(shouldRunModelRule(ucRule, { ...plain, assistantText: "准备提交并部署这次改动" })).toBe(true);
  });
});
