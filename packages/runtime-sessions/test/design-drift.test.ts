import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DESIGN_CONTEXT_MARK, designContextBlock, designDriftProblemLines, hasDesignSystem, isDesignUiFile, MAX_DESIGN_PROBLEMS, type DesignDriftProblem } from "../src/design-drift.js";
import { ENFORCEMENT_PROMPT_MARK } from "../src/memory-enforcement.js";
import { prependPlatformPreamble, userVisiblePrompt, USER_MESSAGE_MARK } from "../src/platform-skills.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

const problem = (file: string, key = "color|#123", lines = [3]): DesignDriftProblem => ({ file, rule: "color-literal", key, lines, hint: "改用 var(--…) 语义色" });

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
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver, calls: Array<{ root: string; changed: string[] }>;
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
    mgr.setDesignDriftChecker((root, changed) => {
      calls.push({ root, changed: [...changed] });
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
    expect(mgr.store.events(pid).some((e) => e.key === "platform-design:1")).toBe(true);
    expect(mgr.store.events(pid).find((e) => e.key.startsWith("user:"))!.text).toBe("把按钮改成圆角");
  });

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

  it("a turn that touches no UI file never runs the checker", async () => {
    const pid = await start("写个说明");
    put("README.md", "hi");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(calls).toHaveLength(0);
    expect(driver.turns).toHaveLength(1);
  });

  it("the entry point comes back on the turn after UI files were touched, not on unrelated ones", async () => {
    const pid = await start();
    put("apps/web/public/styles.css", "a{color:var(--text)}\nb{color:var(--accent)}\n");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await mgr.sendTurn(pid, { idempotencyKey: "dd-turn-2", prompt: "再大一点", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.prompt.startsWith(DESIGN_CONTEXT_MARK)).toBe(true);
    finish(1);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await mgr.sendTurn(pid, { idempotencyKey: "dd-turn-3", prompt: "好了", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 3);
    expect(driver.turns[2]!.args.prompt).toBe("好了");
  }, 60000);

  it("does nothing in a repo without a design system, or without an installed checker", async () => {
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
