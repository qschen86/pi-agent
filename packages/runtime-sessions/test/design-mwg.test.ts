import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESIGN_AESTHETIC_TIER_LINE, DESIGN_CONTEXT_MARK, DESIGN_MWG_LINE, MAX_LEGACY_SHOWN, designContextBlock, designLegacyReminderBlock, type DesignLegacyFinding, type DesignLegacyResult } from "../src/design-drift.js";
import { designAppOf, isRegisteredUiFile, readDesignRegistry, relativeInApp } from "../src/design-contract.js";
import { ENFORCEMENT_PROMPT_MARK } from "../src/memory-enforcement.js";
import { USER_MESSAGE_MARK } from "../src/platform-skills.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { FakeDriver, until, tick } from "./fake-driver.js";
// @ts-expect-error 宿主脚本是 .mjs，没有类型声明
import { appOfUiFile, readRegistryApps } from "../../../scripts/lib/mwg.mjs";

const finding = (file: string, guideId = "ime-safe-enter-submit", line = 3): DesignLegacyFinding => ({ file, line, guideId, ruleId: guideId, message: "Enter without isComposing" });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("现代网页写法（WP4）：纯逻辑", () => {
  it("规范入口只在扫描器可用时多一行 MWG 说明，并写清「视觉以本规范为准、只提醒不拦」", () => {
    expect(designContextBlock()).not.toContain("Modern Web Guidance");
    const withMwg = designContextBlock(true, undefined, { mwg: true });
    expect(withMwg).toContain(DESIGN_MWG_LINE);
    expect(DESIGN_MWG_LINE).toMatch(/视觉和 token 以本规范为准/);
    expect(DESIGN_MWG_LINE).toMatch(/只记录、下一轮提醒，不拦/);
    expect(withMwg.length).toBeLessThan(900);
  });

  it("WP5 审美分层：规范入口总带一行分层说明——签了合同的应用只拿上游指南自查，新应用 / 明说重设计才用它定方向", () => {
    expect(designContextBlock()).toContain(DESIGN_AESTHETIC_TIER_LINE);
    expect(DESIGN_AESTHETIC_TIER_LINE).toMatch(/生效 r…」的应用按合同做/);
    expect(DESIGN_AESTHETIC_TIER_LINE).toContain("aesthetics-tiers.md");
  });

  it("提醒块列出文件、行号和指南 id，超出上限折叠，并要求不改基线", () => {
    const many = Array.from({ length: MAX_LEGACY_SHOWN + 2 }, (_, i) => finding(`apps/web/public/a${i}.js`));
    const text = designLegacyReminderBlock(many);
    expect(text.startsWith(DESIGN_CONTEXT_MARK)).toBe(true);
    expect(text).toContain("apps/web/public/a0.js:3  ime-safe-enter-submit");
    expect(text).toContain("另有 2 处");
    expect(text).toContain("不要改 mwg-legacy-baseline.json");
  });

  it("宿主脚本判界面文件的口径与 design-contract 的 polish 口径一致（对拍）", () => {
    const root = join(__dirname, "..", "..", "..");
    const registry = readDesignRegistry(root)!;
    const apps = readRegistryApps(root) as Array<{ appId: string }>;
    const samples = [
      "apps/web/public/notes.js", "apps/web/public/styles.css", "apps/web/public/index.html", "apps/web/public/sub/x.js", "apps/web/src/server.ts",
      "apps/word-detective/app.js", "apps/word-detective/styles.css", "apps/word-detective/test/x.js", "apps/word-detective/data/a.js", "apps/word-detective/.design/x.css",
      "apps/pet-math-game/src/game.js", "apps/pet-math-game/game.test.js", "README.md",
    ];
    for (const path of samples) {
      const mine = (appOfUiFile(apps, path) as { appId: string } | undefined)?.appId;
      const app = designAppOf(registry, path);
      const theirs = app && isRegisteredUiFile(app, relativeInApp(app, path) ?? "", "polish") ? app.appId : undefined;
      expect(mine, path).toBe(theirs);
    }
  });
});

describe("manager：现代网页写法只记录、下一轮提醒，不续发", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver, calls: Array<{ changed: string[] }>;
  let next: DesignLegacyResult;
  const put = (rel: string, text: string) => { mkdirSync(dirname(join(ws, rel)), { recursive: true }); writeFileSync(join(ws, rel), text); };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ws });
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-mwg-")); ws = join(dir, "work"); mkdirSync(ws);
    put("apps/web/.design/ratchet-baseline.json", "{}"); put("docs/design/ui-principles.md", "# p"); put("apps/web/public/notes.js", "// a\n");
    git("init", "-q"); git("add", "-A"); git("commit", "-qm", "init");
    driver = new FakeDriver("codex"); calls = [];
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
    mgr.setDesignDriftChecker(() => []);
    next = { ok: true, findings: [], scanned: 0 };
    mgr.setDesignLegacyChecker((_root, changed) => { calls.push({ changed: [...changed] }); return next; });
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });
  const start = async (prompt = "把弹窗改一下") => {
    const { session } = await mgr.create({ idempotencyKey: "mwg-create-1", runtimeKind: "codex", workspace: ws, title: "t", prompt, confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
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

  it("设计轮次日志（v4.32）：轮前载入规范记版本，回合结束每道设计检查各记一行结论（不记进行中）", async () => {
    const rows: Array<Record<string, unknown>> = [];
    mgr.setDesignJournal((r) => rows.push(r as never));
    const pid = await start();
    put("apps/web/public/notes.js", "input.onkeydown = e => { if (e.key === 'Enter') save(); };\n");
    next = { ok: true, findings: [finding("apps/web/public/notes.js")], scanned: 1 };
    finish(0);
    await until(() => rows.some((r) => r.kind === "gate" && r.id === "design-mwg"), 15000);
    expect(rows.find((r) => r.kind === "context")).toMatchObject({ session: pid, turnNo: 1, mode: "full", apps: expect.any(Array) });
    const gates = rows.filter((r) => r.kind === "gate").map((r) => [r.id, r.state]);
    expect(gates).toEqual(expect.arrayContaining([["design-drift", "passed"], ["design-mwg", "advisory"]]));
    expect(gates.some(([, st]) => st === "running")).toBe(false);
    expect(rows.every((r) => r.session === pid && r.turnNo === 1)).toBe(true);
  }, 60000);

  it("首轮规范入口带上 MWG 一行", async () => {
    await start();
    expect(driver.turns[0]!.args.prompt).toContain(DESIGN_MWG_LINE);
  });

  it("多出来的过时写法：时间线记一条、不续发；下一轮人发消息时提醒一次，之后同一处不再重复", async () => {
    const pid = await start();
    put("apps/web/public/notes.js", "input.onkeydown = e => { if (e.key === 'Enter') save(); };\n");
    next = { ok: true, findings: [finding("apps/web/public/notes.js")], scanned: 1 };
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.key === "design-mwg:1"), 15000);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(driver.turns).toHaveLength(1); // 不续发
    expect(calls[0]).toEqual({ changed: ["apps/web/public/notes.js"] });
    expect(mgr.store.events(pid).find((e) => e.key === "design-mwg:1")!.text).toMatch(/多出 1 处过时写法（只记录，不拦；下一轮提醒模型）：apps\/web\/public\/notes\.js:3 {2}ime-safe-enter-submit/);

    await send(pid, "mwg-turn-02", "继续");
    await until(() => driver.turns.length === 2);
    const p2 = driver.turns[1]!.args.prompt;
    expect(p2).toContain(designLegacyReminderBlock([finding("apps/web/public/notes.js")]));
    expect(p2.endsWith(`${USER_MESSAGE_MARK}继续`)).toBe(true);
    expect(mgr.store.events(pid).find((e) => e.key === "platform-design-mwg:2")?.injection?.label).toBe("现代网页写法提醒");

    // 同一处没改：再扫到也不重复提醒
    put("apps/web/public/notes.js", "input.onkeydown = e => { if (e.key === 'Enter') save(); };\n// 2\n");
    finish(1);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(mgr.store.events(pid).some((e) => e.key === "design-mwg:2")).toBe(false);
    await send(pid, "mwg-turn-03", "好了");
    await until(() => driver.turns.length === 3);
    expect(driver.turns[2]!.args.prompt).not.toContain("过时写法");
  }, 60000);

  it("扫描器不可用：每个会话在时间线说一次原因，不当作扫过", async () => {
    const pid = await start();
    next = { ok: false, reason: "宿主没有安装 modern-web-guidance" };
    put("apps/web/public/notes.js", "// b\n");
    finish(0);
    await until(() => mgr.store.events(pid).some((e) => e.key === "design-mwg:1"), 15000);
    expect(mgr.store.events(pid).find((e) => e.key === "design-mwg:1")!.text).toBe("现代网页写法检查没能运行（宿主没有安装 modern-web-guidance），本轮没有扫描过时写法");
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await send(pid, "mwg-turn-u2", "再改改");
    await until(() => driver.turns.length === 2);
    put("apps/web/public/notes.js", "// c\n");
    finish(1);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(mgr.store.events(pid).some((e) => e.key === "design-mwg:2")).toBe(false);
    expect(driver.turns).toHaveLength(2);
  }, 60000);

  it("平台检查反馈轮不插提醒，留到人发的下一轮", async () => {
    const pid = await start();
    // 同一轮里设计漂移也不通过：会续发一轮检查反馈
    mgr.setDesignDriftChecker((_root, changed) => changed.length && driver.turns.length === 1 ? [{ file: "apps/web/public/notes.js", rule: "color-literal", key: "color|#123", lines: [1], hint: "改用变量" }] : []);
    put("apps/web/public/notes.js", "x\n");
    next = { ok: true, findings: [finding("apps/web/public/notes.js", "dialog", 9)], scanned: 1 };
    finish(0);
    await until(() => driver.turns.length === 2, 15000);
    expect(driver.turns[1]!.args.prompt.startsWith(ENFORCEMENT_PROMPT_MARK)).toBe(true);
    expect(driver.turns[1]!.args.prompt).not.toContain("过时写法");
    finish(1);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await send(pid, "mwg-after", "下一步");
    await until(() => driver.turns.length === 3);
    expect(driver.turns[2]!.args.prompt).toContain("apps/web/public/notes.js:9  dialog");
  }, 60000);

  it("没改界面文件不扫", async () => {
    const pid = await start("写个说明");
    put("README.md", "hi");
    finish(0);
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await tick(100);
    expect(calls).toHaveLength(0);
  });
});
