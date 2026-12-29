import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESIGN_CHECK_UNAVAILABLE, DESIGN_CONTEXT_MARK, DESIGN_UI_INTENT, designContextBlock, designDriftProblemLines, designReminderBlock, hasDesignSystem, isDesignUiFile, MAX_DESIGN_PROBLEMS, type DesignDriftProblem, type DesignDriftMeta } from "../src/design-drift.js";
import { ENFORCEMENT_PROMPT_MARK } from "../src/memory-enforcement.js";
import { prependPlatformPreamble, userVisiblePrompt, USER_MESSAGE_MARK } from "../src/platform-skills.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { FakeDriver, until, tick } from "./fake-driver.js";
import type { CapabilityName } from "../src/types.js";
import type { ProbeOutcome } from "../src/driver.js";

const problem = (file: string, key = "color|#123", lines = [3]): DesignDriftProblem => ({ file, rule: "color-literal", key, lines, hint: "改用 var(--…) 语义色" });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("design drift: pure helpers", () => {
  it("only stylesheets and public JS of the main app, and sub-app main stylesheets, count as UI files", () => {
    for (const p of ["apps/web/public/styles.css", "apps/web/public/runtime-chat.js", "apps/wrong-book/styles.css"]) expect(isDesignUiFile(p), p).toBe(true);
    for (const p of ["apps/web/src/server.ts", "apps/web/public/img/a.png", "apps/web/public/sub/x.css", "docs/design/ui-principles.md", "apps/web/.design/ratchet-baseline.json"]) expect(isDesignUiFile(p), p).toBe(false);
  });

  it("the context block is short and names the entry points, not the whole spec", () => {
    const text = designContextBlock();
    expect(text.startsWith(DESIGN_CONTEXT_MARK)).toBe(true);
    expect(text.length).toBeLessThan(700);
    for (const need of ["TOKENS", "ui-principles.md", "design-ratchet.mjs", "ratchet-ok", "自由"]) expect(text).toContain(need);
  });

  it("problem lines carry file, lines and the fix hint, and are capped", () => {
    expect(designDriftProblemLines([problem("apps/web/public/styles.css", "color|#123", [3, 9])])).toEqual(["apps/web/public/styles.css:3,9  color|#123（color-literal）→ 改用 var(--…) 语义色"]);
    const many = Array.from({ length: MAX_DESIGN_PROBLEMS + 3 }, (_, i) => problem("a.css", `k${i}`));
    const lines = designDriftProblemLines(many);
    expect(lines).toHaveLength(MAX_DESIGN_PROBLEMS + 1);
    expect(lines.at(-1)).toContain("另有 3 处");
  });

  it("the design preamble is stripped from what the conversation shows, with or without other platform prefixes", () => {
    const user = "把按钮改成圆角";
    const alone = prependPlatformPreamble(designContextBlock(), user);
    expect(alone).toBe(`${designContextBlock()}${USER_MESSAGE_MARK}${user}`);
    expect(userVisiblePrompt(alone)).toBe(user);
    const withMemory = prependPlatformPreamble(designContextBlock(), prependPlatformPreamble("【平台公共记忆】x", user));
    expect(withMemory.split(USER_MESSAGE_MARK)).toHaveLength(2);
    expect(userVisiblePrompt(withMemory)).toBe(user);
  });
});

describe("manager: 设计漂移守护", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver, calls: Array<{ root: string; changed: string[]; meta?: DesignDriftMeta }>;
  const put = (rel: string, text: string) => { mkdirSync(dirname(join(ws, rel)), { recursive: true }); writeFileSync(join(ws, rel), text); };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ws });
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-design-")); ws = join(dir, "work"); mkdirSync(ws);
    put("apps/web/.design/ratchet-baseline.json", "{}"); put("docs/design/ui-principles.md", "# p"); put("apps/web/public/styles.css", "a{color:var(--text)}\n");
    git("init", "-q"); git("add", "-A"); git("commit", "-qm", "init");
    driver = new FakeDriver("codex"); calls = [];
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
    // 假棘轮：样式表里出现 #123 就算一处新增违规
    mgr.setDesignDriftChecker((root, changed, meta) => {
      calls.push({ root, changed: [...changed], ...(meta ? { meta } : {}) });
      return readFileSync(join(root, "apps/web/public/styles.css"), "utf8").includes("#123") ? [problem("apps/web/public/styles.css")] : [];
    });
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });
  const start = async (prompt = "把按钮改成圆角") => {
    const { session } = await mgr.create({ idempotencyKey: "dd-create-1", runtimeKind: "codex", workspace: ws, title: "t", prompt, confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    await until(() => driver.turns.length === 1);
    return session.platformSessionId;
  };
  const finish = (n: number, text = "已改好。") => {
    driver.turns[n]!.sink.event({ key: `msg-${n}`, kind: "message", role: "assistant", text, source: "stream", parserVersion: "t", availability: "recorded" });
    driver.turns[n]!.finish({ status: "completed" });
  };

  it("first turn gets the design entry point; the conversation still shows only the user's words", async () => {
    const pid = await start();
    const prompt = driver.turns[0]!.args.prompt;
    expect(prompt.startsWith(DESIGN_CONTEXT_MARK)).toBe(true);
    expect(prompt.endsWith(`${USER_MESSAGE_MARK}把按钮改成圆角`)).toBe(true);
    const designNotice = mgr.store.events(pid).find((e) => e.key === "platform-design:1");
    expect(designNotice?.injection).toEqual({ label: "平台设计规范", text: designContextBlock(), count: 1 });
    expect(mgr.store.events(pid).find((e) => e.key.startsWith("user:"))!.text).toBe("把按钮改成圆角");
  });

  it("supplements UI public memory when a non-UI session switches into UI work on a later turn", async () => {
    const seen: Array<{ prompt?: string; onlyScenes?: readonly string[] }> = [];
    mgr.setPublicMemoryProvider((ctx) => {
      seen.push({ ...(ctx.prompt !== undefined ? { prompt: ctx.prompt } : {}), ...(ctx.onlyScenes ? { onlyScenes: ctx.onlyScenes } : {}) });
      if (ctx.onlyScenes?.includes("ui")) {
        return { text: "【平台公共记忆】本轮涉及界面/样式任务，补充载入：\n- 手机端不横向滚动", count: 1, sceneSupplement: true, topicIds: ["t-ui"] };
      }
      return { text: "【平台公共记忆】\n- 用中文沟通", count: 1, onDemand: 3, topicIds: ["t-lang"] };
    });
    // 记忆 harness 台账的观察点：首轮注入和中途场景补载各通知一次，带轮次、类型和送到模型面前的条目
    const injected: Array<{ turnNo?: number; kind?: string; topicIds?: string[] }> = [];
    mgr.setPublicMemoryObserver({ injected: (c) => { injected.push({ turnNo: c.turnNo, kind: c.kind, topicIds: c.topicIds }); } });
    const pid = await start("失败了，看一下原因");
    expect(seen).toEqual([{ prompt: "失败了，看一下原因" }]);
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await mgr.sendTurn(pid, { idempotencyKey: "dd-switch-ui", prompt: "把首页按钮改成圆角", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ prompt: "把首页按钮改成圆角", onlyScenes: ["ui"] });
    const sent2 = driver.turns[1]!.args.prompt;
    expect(sent2).toContain("手机端不横向滚动");
    expect(sent2).toContain(DESIGN_CONTEXT_MARK);
    const supNotice = mgr.store.events(pid).find((e) => e.key === "platform-memory:2");
    expect(supNotice?.text).toBe("已补载界面相关公共记忆：1 条");
    expect(supNotice?.injection?.text).toContain("手机端不横向滚动");
    expect(injected).toEqual([{ turnNo: 1, kind: "first", topicIds: ["t-lang"] }, { turnNo: 2, kind: "scene", topicIds: ["t-ui"] }]);
  }, 60000);

  it("a new violation in a changed stylesheet is sent back once with file and line; fixing it ends the chain", async () => {
    const pid = await start();
    put("apps/web/public/styles.css", "a{color:var(--text)}\nb{color:#123}\n");
    finish(0);
    await until(() => driver.turns.length === 2, 15000);
    const feedback = driver.turns[1]!.args.prompt;
    expect(feedback).toContain(ENFORCEMENT_PROMPT_MARK);
    expect(feedback).toContain("apps/web/public/styles.css:3");
    expect(feedback).not.toContain(DESIGN_CONTEXT_MARK);
    expect(calls[0]).toMatchObject({ changed: ["apps/web/public/styles.css"] });
    put("apps/web/public/styles.css", "a{color:var(--text)}\nb{color:var(--accent)}\n");
    finish(1, "已改成变量。");
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(2);
  }, 60000);

  it("stops after two reminders and leaves a notice instead of looping", async () => {
    const pid = await start();
    put("apps/web/public/styles.css", "b{color:#123}\n");
    finish(0);
    await until(() => driver.turns.length === 2, 15000);
    finish(1, "还在");
    await until(() => driver.turns.length === 3, 15000);
    finish(2, "仍在");
    await until(() => mgr.store.events(pid).some((e) => e.text?.startsWith("设计规范检查仍有")), 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(3);
  }, 60000);

  it("基线不可用不发回模型返工：只在时间线提示一次，同一会话后面的回合不再重复提示", async () => {
    mgr.setDesignDriftChecker((root, changed, meta) => {
      calls.push({ root, changed: [...changed], ...(meta ? { meta } : {}) });
      return [{ file: "apps/web/.design/ratchet-baseline.json", rule: "baseline-unavailable", key: "binding-mismatch", lines: [], hint: "等人重新基线" }];
    });
    const pid = await start();
    put("apps/web/public/styles.css", "a{color:var(--text)}\nb{margin:0}\n");
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.text?.startsWith("设计基线等人重新绑定")), 15000);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(1);
    await mgr.sendTurn(pid, { idempotencyKey: "dd-send-2", prompt: "再改一下", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2, 15000);
    put("apps/web/public/styles.css", "a{color:var(--text)}\nb{margin:1px}\n");
    finish(1);
    await until(() => calls.length === 2, 15000);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(2);
    expect(mgr.store.events(pid).filter((e) => e.text?.startsWith("设计基线等人重新绑定"))).toHaveLength(1);
  }, 60000);

  it("a turn that touches no UI file never runs the checker", async () => {
    const pid = await start("写个说明");
    put("README.md", "hi");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(calls).toHaveLength(0);
    expect(driver.turns).toHaveLength(1);
  });

  it("the entry point comes back on the turn after UI files were touched (as a 1-line reminder once already loaded), not on unrelated ones", async () => {
    const pid = await start();
    put("apps/web/public/styles.css", "a{color:var(--text)}\nb{color:var(--accent)}\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await mgr.sendTurn(pid, { idempotencyKey: "dd-turn-2", prompt: "再大一点", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.prompt).toBe(`${designReminderBlock()}${USER_MESSAGE_MARK}再大一点`);
    finish(1);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await mgr.sendTurn(pid, { idempotencyKey: "dd-turn-3", prompt: "好了", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 3);
    expect(driver.turns[2]!.args.prompt).toBe("好了");
  }, 60000);

  it("non-UI first turns skip the design entry point until UI files are actually touched", async () => {
    expect(DESIGN_UI_INTENT.test("失败了，看一下原因")).toBe(false);
    const pid = await start("失败了，看一下原因");
    expect(driver.turns[0]!.args.prompt).toBe("失败了，看一下原因");
    expect(mgr.store.events(pid).some((e) => e.key === "platform-design:1")).toBe(false);
    // 如果这一轮中途真的改到了前端文件，下一轮再补注完整设计规范入口
    put("apps/web/public/styles.css", "a{color:var(--text)}\nb{color:var(--accent)}\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await mgr.sendTurn(pid, { idempotencyKey: "dd-late-2", prompt: "再调一下", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.prompt).toBe(`${designContextBlock()}${USER_MESSAGE_MARK}再调一下`);
  }, 60000);

  it("combines multiple fast-check failures (design drift + deliverable) into a single remediation turn", async () => {
    mgr.setDeliverableChecker(async () => []);
    const pid = await start();
    put("apps/web/public/styles.css", "a{color:var(--text)}\nb{color:#123}\n");
    finish(0, "已改好，打开 http://127.0.0.1:8780/ 看看");
    await until(() => driver.turns.length === 2, 15000);
    const combined = driver.turns[1]!.args.prompt;
    expect(combined).toContain("综合检查反馈（共 2 项未通过");
    expect(combined).toContain("【待补齐项 1】");
    expect(combined).toContain("【待补齐项 2】");
    expect(combined).toContain("apps/web/public/styles.css:3");
    expect(combined).toContain("http://127.0.0.1:8780/");
    // 一次性修完两项后直接结束，不再多次打回
    put("apps/web/public/styles.css", "a{color:var(--text)}\nb{color:var(--accent)}\n");
    finish(1, "已改用语义变量并移除本机链接。");
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(2);
  }, 60000);

  it("falls back runtime guardrails into first-turn user preamble when roleInstructions is unsupported", async () => {
    const qDriver = new FakeDriver("qodercn");
    qDriver.probe = async (): Promise<ProbeOutcome> => {
      const base = await new FakeDriver("qodercn").probe();
      return { ...base, capabilities: { ...base.capabilities, roleInstructions: { status: "unsupported", reason: "unsupported" } } as Record<CapabilityName, ProbeOutcome["capabilities"][CapabilityName]> };
    };
    const qMgr = new RuntimeSessionManager({ dataDir: join(dir, "data-q"), drivers: { qodercn: qDriver }, skipRecovery: true });
    try {
      qMgr.updateSettings({ workspaceRoots: [ws] }, "test"); await qMgr.probe("qodercn");
      const { session } = await qMgr.create({ idempotencyKey: "q-fallback-1", runtimeKind: "qodercn", workspace: ws, title: "q", prompt: "排查下原因", confirmedProfileVersion: qMgr.profile("qodercn")!.checkedAt }, "test");
      await until(() => qDriver.turns.length === 1);
      const sent = qDriver.turns[0]!.args;
      expect(sent.roleInstructions).toBeUndefined();
      expect(sent.prompt).toContain("【平台运行规范】");
      expect(sent.prompt).toContain("platform_browser");
      expect(userVisiblePrompt(sent.prompt)).toBe("排查下原因");
      expect(qMgr.store.events(session.platformSessionId).find((e) => e.key.startsWith("user:"))!.text).toBe("排查下原因");
    } finally { qMgr.shutdown(); await tick(35); }
  });

  it("按注册表把一轮改动分到各自应用；没登记的界面文件单独提示", async () => {
    put("skills/platform/ui-design-refinement/targets.json", JSON.stringify({ schemaVersion: 3, policyVersion: "v1", targets: [
      { appId: "heji-web", workspace: "apps/web", adapterId: "heji-web", mode: "enforced" },
      { appId: "policy-book", workspace: "apps/policy-book", adapterId: "static-site", mode: "enforced" },
    ] }));
    const seen: Array<{ changed: string[]; meta?: DesignDriftMeta }> = [];
    mgr.setDesignDriftChecker((root, changed, meta) => { seen.push({ changed: [...changed], ...(meta ? { meta } : {}) }); return []; });
    const pid = await start();
    put("apps/web/public/styles.css", "a{color:var(--text)}\nc{color:var(--muted)}\n");
    put("apps/policy-book/styles.css", "b{color:var(--text)}\n");
    put("projects/other/index.html", "<!doctype html>\n");
    put("projects/other/App.tsx", "export default () => null;\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.changed).toEqual(["apps/policy-book/styles.css", "apps/web/public/styles.css"]);
    expect(seen[0]!.meta?.apps).toEqual([
      { appId: "heji-web", files: ["apps/web/public/styles.css"] },
      { appId: "policy-book", files: ["apps/policy-book/styles.css"] },
    ]);
    expect(seen[0]!.meta?.ambiguous).toEqual(["projects/other/App.tsx", "projects/other/index.html"]);
    expect(mgr.store.events(pid).find((e) => e.key === "design-unregistered:1")?.text).toContain("2 个界面文件不属于任何已登记应用");
  }, 60000);

  it("检查器没装也注入规范，并明确这轮没有自动检查", async () => {
    mgr.setDesignDriftChecker(undefined);
    const pid = await start();
    const prompt = driver.turns[0]!.args.prompt;
    expect(prompt.startsWith(DESIGN_CONTEXT_MARK)).toBe(true);
    expect(prompt).toContain(DESIGN_CHECK_UNAVAILABLE);
    expect(mgr.store.events(pid).find((e) => e.key === "platform-design:1")?.text).toContain("自动检查器不可用");
    put("apps/web/public/styles.css", "b{color:#123}\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(calls).toHaveLength(0);
    expect(driver.turns).toHaveLength(1);
  }, 60000);

  // 群聊成员都带 role 绑定（room-member）。可写成员在自己的 worktree 里真改界面文件，必须同样注入规范并做回合末检查；
  // 但成员只能由人在群里 @ 投递（ROOM_OWNED），查到违规只留通知、不自动续轮。只读成员仍豁免。
  const startMember = async (permissionMode: string, prompt = "把按钮改成圆角") => {
    const { session } = await mgr.create({ idempotencyKey: `dd-room-${permissionMode}`, runtimeKind: "codex", workspace: ws, title: "群 · @a", prompt: "等待人类 @", permissionMode,
      roomRef: { roomId: "room-1", memberId: "mem-1" }, deferFirstTurn: true, role: { definitionRef: "room-member@1", templateVersion: "room@1", instructions: "你是群聊成员 @a" },
      confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    const pid = session.platformSessionId;
    await expect(mgr.sendTurn(pid, { idempotencyKey: `dd-room-direct-${permissionMode}`, prompt, expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test")).rejects.toMatchObject({ code: "ROOM_OWNED" });
    await mgr.sendTurn(pid, { idempotencyKey: `dd-room-turn-${permissionMode}`, prompt, expectedRevision: mgr.store.binding(pid)!.bindingRevision, roomDelivery: true } as never, "test");
    await until(() => driver.turns.length === 1);
    return pid;
  };

  it("群聊可写成员：注入规范、回合末照样检查；查到违规只在时间线留通知，不绕过群聊自动续轮", async () => {
    const pid = await startMember("auto-review");
    expect(driver.turns[0]!.args.prompt.startsWith(DESIGN_CONTEXT_MARK)).toBe(true);
    expect(mgr.store.events(pid).find((e) => e.key.startsWith("platform-design:"))?.injection?.label).toBe("平台设计规范");
    put("apps/web/public/styles.css", "a{color:var(--text)}\nb{color:#123}\n");
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.key.startsWith("design-drift:")), 15000);
    await tick(100);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ changed: ["apps/web/public/styles.css"] });
    const notice = mgr.store.events(pid).find((e) => e.key.startsWith("design-drift:"))!;
    expect(notice.text).toContain("群聊成员不自动续轮");
    expect(notice.text).toContain("apps/web/public/styles.css:3");
    expect(driver.turns).toHaveLength(1);
  }, 60000);

  it("群聊只读成员：不注入规范、不检查", async () => {
    await startMember("read-only");
    expect(driver.turns[0]!.args.prompt.startsWith(DESIGN_CONTEXT_MARK)).toBe(false);
    put("apps/web/public/styles.css", "b{color:#123}\n");
    finish(0);
    await tick(300);
    expect(calls).toHaveLength(0);
    expect(driver.turns).toHaveLength(1);
  }, 60000);

  it("does nothing in a repo without a design system", async () => {
    rmSync(join(ws, "docs/design"), { recursive: true });
    expect(hasDesignSystem(ws)).toBe(false);
    const pid = await start();
    expect(driver.turns[0]!.args.prompt).toBe("把按钮改成圆角");
    put("apps/web/public/styles.css", "b{color:#123}\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(calls).toHaveLength(0);
    expect(driver.turns).toHaveLength(1);
  });
});
