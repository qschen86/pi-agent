/**
 * 界面改动授权第二批：回合末核对（观察期只记录）。补救链结束后才核对一次、覆盖整条链；只在时间线说一句，不续发、不发给模型。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { designGrantAuditNotice, type DesignGrantAuditInput, type DesignGrantAuditResult } from "../src/design-grants.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

const result = (over: Partial<DesignGrantAuditResult>): DesignGrantAuditResult => ({ appId: "heji-web", appName: "主应用", verdict: "fix", revision: "r0005", signals: [], files: 1, ...over });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("回合末授权核对：通知文案", () => {
  it("全部有授权不提示；修复 / 缺授权 / 授权失效各说一句，写明观察期只记录", () => {
    expect(designGrantAuditNotice([result({ verdict: "granted" })])).toBeNull();
    expect(designGrantAuditNotice([result({}), result({ appId: "demo", appName: "演示", verdict: "missing", signals: ["新增 1 个界面文件：a.html"] }), result({ appId: "b", appName: undefined, verdict: "stale", revision: "r0002", signals: ["改了 token 定义：x.css"] })]))
      .toBe("界面改动授权核对（观察期，只记录不拦）：主应用 按修复记录，绑定合同第 5 版；演示 没有授权却改了视觉（新增 1 个界面文件：a.html）；b 的授权因合同已换成第 2 版失效，又改了视觉（改了 token 定义：x.css），需要重新确认稿子");
    expect(designGrantAuditNotice([result({ revision: null })])).toContain("绑定合同未签发");
  });
});

describe("manager：补救链结束后核对一次", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver, calls: DesignGrantAuditInput[], next: DesignGrantAuditResult[];
  const put = (rel: string, text: string) => { mkdirSync(dirname(join(ws, rel)), { recursive: true }); writeFileSync(join(ws, rel), text); };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ws, encoding: "utf8" }).trim();
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-grant-audit-")); ws = join(dir, "work"); mkdirSync(ws);
    put("skills/platform/ui-design-refinement/targets.json", JSON.stringify({ schemaVersion: 3, targets: [{ appId: "heji-web", name: "主应用", workspace: "apps/web", adapterId: "heji-web", mode: "enforced" }] }));
    put("apps/web/.design/ratchet-baseline.json", "{}"); put("docs/design/ui-principles.md", "# p"); put("apps/web/public/notes.js", "// a\n");
    git("init", "-q"); git("add", "-A"); git("commit", "-qm", "init");
    put("apps/web/public/draft.html", "<p>草稿</p>\n"); // 回合开始前就在、没提交
    driver = new FakeDriver("codex"); calls = []; next = [result({})];
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
    mgr.setDesignGrantAuditor(async (input) => { calls.push(input); return next; });
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });
  const start = async (prompt = "把弹窗改一下") => {
    const { session } = await mgr.create({ idempotencyKey: "grant-audit-create-1", runtimeKind: "codex", workspace: ws, title: "t", prompt, confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    await until(() => driver.turns.length === 1);
    return session.platformSessionId;
  };
  const finish = (n: number) => {
    driver.turns[n]!.sink.event({ key: `msg-${n}`, kind: "message", role: "assistant", text: "已改好。", source: "stream", parserVersion: "t", availability: "recorded" });
    driver.turns[n]!.finish({ status: "completed" });
  };
  const settle = async (pid: string) => { await until(() => mgr.store.binding(pid)!.status === "idle", 15000); await tick(50); await Promise.all([...mgr.designGrantAuditTasks]); };

  it("改了登记应用的界面文件：交给宿主核对（按应用分组、带链起点与已存在文件），时间线记一句，不续发", async () => {
    mgr.setDesignDriftChecker(() => []);
    const head = git("rev-parse", "HEAD");
    const pid = await start();
    put("apps/web/public/notes.js", "// b\n"); put("apps/web/public/draft.html", "<p>草稿 2</p>\n"); put("README.md", "x");
    finish(0);
    await settle(pid);
    expect(calls).toEqual([{ root: realpathSync(ws), platformSessionId: pid, turnNo: 1, since: 1, apps: [{ appId: "heji-web", files: ["apps/web/public/draft.html", "apps/web/public/notes.js"] }], baseHead: head, existedAtBase: ["apps/web/public/draft.html"] }]);
    expect(mgr.store.events(pid).find((e) => e.key === "design-grant-audit:1")?.text).toBe("界面改动授权核对（观察期，只记录不拦）：主应用 按修复记录，绑定合同第 5 版");
    expect(driver.turns).toHaveLength(1);
  }, 30000);

  it("全部有授权：只记审计，不在时间线提示", async () => {
    mgr.setDesignDriftChecker(() => []);
    next = [result({ verdict: "granted" })];
    const pid = await start();
    put("apps/web/public/notes.js", "// c\n");
    finish(0);
    await settle(pid);
    expect(calls).toHaveLength(1);
    expect(mgr.store.events(pid).some((e) => e.key === "design-grant-audit:1")).toBe(false);
  }, 30000);

  it("设计漂移续发了一轮：等补救链结束才核对一次，范围从链起点算", async () => {
    mgr.setDesignDriftChecker((_root, changed) => changed.length && driver.turns.length === 1 ? [{ file: "apps/web/public/notes.js", rule: "color-literal", key: "color|#123", lines: [1], hint: "改用变量" }] : []);
    const pid = await start();
    put("apps/web/public/notes.js", "// d\n");
    finish(0);
    await until(() => driver.turns.length === 2, 15000);
    expect(calls).toHaveLength(0);
    finish(1);
    await settle(pid);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ turnNo: 2, since: 1 });
    expect(mgr.store.events(pid).some((e) => e.key === "design-grant-audit:2")).toBe(true);
  }, 30000);

  it("没改界面文件不核对", async () => {
    mgr.setDesignDriftChecker(() => []);
    const pid = await start("写个说明");
    put("README.md", "hi");
    finish(0);
    await settle(pid);
    expect(calls).toHaveLength(0);
  }, 30000);
});
