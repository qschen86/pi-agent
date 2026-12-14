import { describe, expect, it } from "vitest";
import { ENFORCEMENT_RULES, enforcementRule, runNodeRules, runRules } from "../src/memory-enforcement.js";
import { ACCEPTANCE, HOLDOUT, type RuleCase } from "./memory-rules-cases.js";

/** 最终判定：本回合不相关就放行，相关再看 check。 */
const verdict = (id: string, ev: RuleCase[1]) => { const r = enforcementRule(id)!; return r.applies(ev) ? r.check(ev) : { pass: true as const }; };

describe("检测规则的四要素齐全（校验节点 / 校验对象范围 / 校验规则 / 结果反馈）", () => {
  for (const r of ENFORCEMENT_RULES) it(`${r.id}`, () => {
    expect(["turn-end", "deploy-request"]).toContain(r.node);
    for (const field of [r.scope, r.criteria, r.feedback, r.title, r.description]) expect(field.length).toBeGreaterThan(15);
    expect(typeof r.applies).toBe("function"); expect(typeof r.check).toBe("function"); expect(typeof r.fits).toBe("function");
  });
});

for (const [label, table] of [["验收用例", ACCEPTANCE], ["留出用例（模型没见过）", HOLDOUT]] as const) {
  for (const [id, cases] of Object.entries(table)) describe(`${id}：${label}`, () => {
    for (const [name, ev, shouldFail] of cases) it(`${name}：${shouldFail ? "判违规" : "放行不误报"}`, () => {
      const v = verdict(id, ev);
      expect(v.pass).toBe(!shouldFail);
      if (shouldFail) { expect((v as { problem?: string }).problem).toBeTruthy(); expect((v as { fix?: string }).fix).toBeTruthy(); }
    });
  });
}

describe("规则只挂给语义一致的记忆（fits）", () => {
  it("入口域名 / 北京时间 / 截图汇报互不串", () => {
    const entry = "所有入口链接和验收核查都使用 console.example.com，不再用 primary.example.com。";
    const time = "时间表达默认按北京时间（UTC+8）：日历、定时任务、新建日程和与用户沟通的时间一律以北京时间为准。";
    const shot = "界面改动后先给真实渲染截图（浅色/夜间、多宽度，表格对照改前改后）。";
    const spacing = "各应用标题栏下方到子 tab 的这段间距要统一为 12px。";
    const deploy = "改动前先确认需求和方案；用户确认部署后，若涉及原生 App，部署就包含 App 的发布。";
    const fits = (id: string, s: string) => enforcementRule(id)!.fits(s);
    expect([fits("entry-domain", entry), fits("beijing-time", time), fits("ui-change-screenshot-table", shot)]).toEqual([true, true, true]);
    for (const s of [spacing, deploy]) for (const id of ["entry-domain", "beijing-time", "ui-change-screenshot-table"]) expect(fits(id, s), `${id} ← ${s}`).toBe(false);
    expect([fits("entry-domain", time), fits("entry-domain", shot), fits("beijing-time", entry), fits("beijing-time", shot), fits("ui-change-screenshot-table", entry), fits("ui-change-screenshot-table", time)]).toEqual([false, false, false, false, false, false]);

    // 第三步 3A 新增规则与原有规则互斥，不串挂
    const acceptShot = "页面验收必须使用平台统一的浏览器截图工具，禁止临时手写浏览器自动化脚本截图；工具不可用时报告原因。";
    const rec = "每轮结束后都给出推荐选项，最多 3 条并按优先级取前 3；部署成功时第一条推荐归档会话，部署失败时第一条推荐重新部署。";
    expect(fits("page-acceptance-screenshot", acceptShot)).toBe(true);
    expect(fits("ui-change-screenshot-table", acceptShot)).toBe(false);
    expect(fits("page-acceptance-screenshot", shot)).toBe(false);
    expect(fits("turn-next-recommendations", rec)).toBe(true);
    expect(fits("turn-next-recommendations", shot)).toBe(false);

    // 第三步 3B 部署登记节点规则 fits 精准命中「确认后再提交或部署」，不串原生 App 发布
    const confirmDeploy = "改动前先确认需求和方案；用户确认后再提交或部署。";
    const nativeApp = "用户确认部署后，若涉及原生 App，部署就包含 App 的发布，不要直接把 APK 文件交给用户。";
    expect(fits("deploy-user-confirmation", confirmDeploy)).toBe(true);
    expect(fits("deploy-user-confirmation", nativeApp)).toBe(false);
    expect(fits("deploy-user-confirmation", shot)).toBe(false);
  });
});

describe("第三步 3B 部署登记节点规则：deploy-user-confirmation", () => {
  it("CLI 无确认拦截、有明确确认放行；Web 人工点击、平台自动重试、回滚与 turn-end 循环互不串扰", () => {
    const r = enforcementRule("deploy-user-confirmation")!;
    expect(r.node).toBe("deploy-request");
    expect(r.probes).toEqual(["user-confirmation"]);

    const noConfirm = { recentUserMessages: [{ turnNo: 1, at: "2026-12-14T00:00:00Z", text: "先把代码写好" }], hasExplicitDeployConfirm: false, matchedQuote: null, matchedTurnNo: null, isAutoRetry: false };
    const withConfirm = { recentUserMessages: [{ turnNo: 2, at: "2026-12-14T00:10:00Z", text: "确认部署" }], hasExplicitDeployConfirm: true, matchedQuote: "确认部署", matchedTurnNo: 2, isAutoRetry: false };
    const autoRetry = { ...noConfirm, isAutoRetry: true };

    // CLI 无确认 → 适用且判不通过
    const cliNoEv = { assistantText: "", editInputs: [], facts: { "user-confirmation": noConfirm, "deploy-check-context": { source: "cli", sessionId: "rt-1" } } };
    expect(r.applies(cliNoEv)).toBe(true);
    expect(r.check(cliNoEv).pass).toBe(false);

    // CLI 有明确确认 → 通过
    const cliOkEv = { assistantText: "", editInputs: [], facts: { "user-confirmation": withConfirm, "deploy-check-context": { source: "cli", sessionId: "rt-1" } } };
    expect(r.applies(cliOkEv)).toBe(true);
    expect(r.check(cliOkEv).pass).toBe(true);

    // Web 手动点击 / 平台自动重试 / 回滚 / 非受管终端 → 豁免不适用
    expect(r.applies({ assistantText: "", editInputs: [], facts: { "user-confirmation": noConfirm, "deploy-check-context": { source: "web-manual", sessionId: "rt-1" } } })).toBe(false);
    expect(r.applies({ assistantText: "", editInputs: [], facts: { "user-confirmation": noConfirm, "deploy-check-context": { source: "auto-retry", sessionId: "rt-1" } } })).toBe(false);
    expect(r.applies({ assistantText: "", editInputs: [], facts: { "user-confirmation": autoRetry, "deploy-check-context": { source: "cli", sessionId: "rt-1" } } })).toBe(false);
    expect(r.applies({ assistantText: "", editInputs: [], facts: { "user-confirmation": noConfirm, "deploy-check-context": { source: "cli", action: "rollback", sessionId: "rt-1" } } })).toBe(false);
    expect(r.applies({ assistantText: "", editInputs: [], facts: { "user-confirmation": noConfirm, "deploy-check-context": { source: "cli", sessionId: null } } })).toBe(false);

    // 节点隔离：runRules（turn-end）跳过 deploy-request 规则；runNodeRules('deploy-request') 才执行
    const active = [{ topicId: "t-confirm", ruleId: "deploy-user-confirmation", topic: "改动前先确认", statement: "用户确认后再提交或部署。" }];
    expect(runRules(active, cliNoEv)).toEqual({ failed: [], passed: [], skipped: [] });
    expect(runNodeRules("deploy-request", active, cliNoEv).failed).toHaveLength(1);
    expect(runNodeRules("deploy-request", active, cliOkEv).passed).toHaveLength(1);
  });
});

describe("第三步 3A 新增代码规则判定：page-acceptance-screenshot / turn-next-recommendations", () => {
  it("page-acceptance-screenshot：拦截手写浏览器脚本与未核验截图，放行合规平台回执与纯文字回合", () => {
    const r = enforcementRule("page-acceptance-screenshot")!;
    expect(r.probes).toEqual(["platform-screenshot"]);
    // 纯文字回合不适用
    expect(r.applies({ assistantText: "已完成后端接口排查。", editInputs: [], facts: { "platform-screenshot": { receipts: [], toolCalls: 0, bannedScriptCalls: [], unverifiedMentions: [] } } })).toBe(false);
    // 手写 playwright 截图脚本 → 判违规
    const badCmd = r.check({
      assistantText: "已完成页面验收",
      editInputs: [],
      facts: { "platform-screenshot": { receipts: [], toolCalls: 0, bannedScriptCalls: ["node -e playwright screenshot a.png"], unverifiedMentions: [] } }
    });
    expect(badCmd.pass).toBe(false);
    expect(badCmd.problem).toContain("playwright");
    // 合规平台回执 → 通过
    const ok = r.check({
      assistantText: "验收截图已附回执。",
      editInputs: [],
      facts: { "platform-screenshot": { receipts: [{ receiptId: "r1", path: ".platform-browser/s/1.png", url: "https://console.example.com", width: 390, height: 844, theme: "light", capturedAt: "2026-12-14T00:00:00Z", verified: true }], toolCalls: 2, bannedScriptCalls: [], unverifiedMentions: [] } }
    });
    expect(ok.pass).toBe(true);
  });

  it("turn-next-recommendations：检查推荐条数 ≤ 3 及部署成功/失败后的首条优先级", () => {
    const r = enforcementRule("turn-next-recommendations")!;
    expect(r.probes).toEqual(["deploy-request"]);
    // 简短回复无推荐区 → 不适用
    expect(r.applies({ assistantText: "DONE", editInputs: [] })).toBe(false);
    // 超过 3 条 → 判违规
    const tooMany = r.check({
      assistantText: "已完成。\n\n### 推荐下一步\n1. A\n2. B\n3. C\n4. D",
      editInputs: []
    });
    expect(tooMany.pass).toBe(false);
    expect(tooMany.problem).toContain("4 条");
    // 部署成功但首条未推荐归档 → 判违规
    const okWrong = r.check({
      assistantText: "部署已上线。\n\n### 推荐下一步\n1. 继续重构\n2. 归档会话",
      editInputs: [],
      facts: { "deploy-request": { before: null, after: null, changed: false, recentNotice: "ok" } }
    });
    expect(okWrong.pass).toBe(false);
    expect(okWrong.problem).toContain("归档");
    // 部署成功首条推荐归档且 ≤ 3 条 → 通过
    expect(r.check({
      assistantText: "部署已上线。\n\n### 推荐下一步\n1. 归档会话\n2. 继续下一批开发",
      editInputs: [],
      facts: { "deploy-request": { before: null, after: null, changed: false, recentNotice: "ok" } }
    }).pass).toBe(true);
    // 部署失败但首条未推荐重新部署 → 判违规
    const failWrong = r.check({
      assistantText: "部署失败了。\n\n### 推荐下一步\n1. 归档会话\n2. 看日志",
      editInputs: [],
      facts: { "deploy-request": { before: null, after: null, changed: false, recentNotice: "failed" } }
    });
    expect(failWrong.pass).toBe(false);
    expect(failWrong.problem).toContain("重新部署");
    // 部署失败首条推荐重新部署 → 通过
    expect(r.check({
      assistantText: "部署失败了。\n\n### 推荐下一步\n1. 重新部署\n2. 排查失败日志",
      editInputs: [],
      facts: { "deploy-request": { before: null, after: null, changed: false, recentNotice: "failed" } }
    }).pass).toBe(true);
  });
});
