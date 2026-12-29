import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RuntimeSessionManager } from "../src/manager.js";
import { isHarnessMessage, isUserAuthored } from "../src/message-origin.js";
import type { UiEvidenceResult } from "../../../scripts/ui-evidence.mjs";
import { FakeDriver, tick, until } from "./fake-driver.js";
import type { RuntimeKind } from "../src/types.js";

const RULE = { topicId: "t-1", ruleId: "ui-change-screenshot-table", statement: "界面改动后用表格对照改前改后截图。", topic: "界面汇报" };
const PREVIEW_URL = "http://127.0.0.1:45678/";
const VIEWPORTS = [["mobile-light", "手机浅色 375"], ["mobile-dark", "手机夜间 375"], ["desktop", "桌面 1280"]] as const;
const TABLE_HEAD = "| 维度 | 改前 | 改后 |\n| --- | --- | --- |";

function tableFor(_dir: string, _sessionId: string, rows: Array<[string, string, string]>) {
  return [TABLE_HEAD, ...rows.map(([label, a, b]) => `| ${label} | ${a} | ${b} |`)].join("\n");
}

function stubShots(root: string, sessionId: string, prefix = "") {
  const base = join(root, ".pi-evidence", sessionId);
  mkdirSync(base, { recursive: true });
  const shots: NonNullable<UiEvidenceResult["shots"]> = [];
  const rows: Array<[string, string, string]> = [];
  for (const [id, label] of VIEWPORTS) {
    const beforeRel = `.pi-evidence/${sessionId}/${prefix}${id}-before.png`;
    const afterRel = `.pi-evidence/${sessionId}/${prefix}${id}-after.png`;
    for (const [which, rel] of [["before", beforeRel], ["after", afterRel]] as const) {
      const file = join(root, rel);
      writeFileSync(file, `fixture-${prefix}${id}-${which}`);
      shots.push({ file, rel, viewport: id, which });
    }
    rows.push([label, `![改前](${beforeRel})`, `![改后](${afterRel})`]);
  }
  return { shots, rows };
}

const tempWorkspace = () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-ui-evidence-"));
  const ws = join(dir, "work");
  mkdirSync(join(ws, "apps/web/public"), { recursive: true });
  mkdirSync(join(ws, "apps/sample-book"), { recursive: true });
  writeFileSync(join(ws, "README.md"), "x\n");
  writeFileSync(join(ws, "apps/web/public/i18n-en.js"), "window.I18N = {};\n");
  writeFileSync(join(ws, "apps/web/public/composer.css"), ".composer { color: #111; }\n");
  writeFileSync(join(ws, "apps/sample-book/styles.css"), ".pb { color: #111; }\n");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ws, stdio: "pipe" });
  git("init", "-q"); git("add", "-A"); git("commit", "-q", "-m", "init");
  return { dir, ws };
};

async function setup(kind: RuntimeKind) {
  const { dir, ws } = tempWorkspace();
  const driver = new FakeDriver(kind);
  driver.steerable = true;
  const mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { [kind]: driver }, skipRecovery: true });
  mgr.updateSettings({ workspaceRoots: [ws] }, "test");
  await mgr.probe(kind);
  mgr.setPublicMemoryProvider(() => ({ text: "【平台公共记忆】\n强约束：\n- 界面改动后用表格对照改前改后截图。", count: 1, rules: [RULE] }));
  expect(typeof (mgr as unknown as { setUiEvidenceRunner?: unknown }).setUiEvidenceRunner).toBe("function");
  const { session } = await mgr.create({ idempotencyKey: `ui-evidence-${kind}-${Date.now()}`, runtimeKind: kind, workspace: ws, title: "t", prompt: "改一下页面样式", confirmedProfileVersion: mgr.profile(kind)!.checkedAt } as never, "test");
  await until(() => driver.turns.length === 1, 5000);
  const pid = session.platformSessionId;
  const editFile = (rel: string, content: string) => {
    const abs = join(ws, rel);
    writeFileSync(abs, content);
    driver.turns[0]!.sink.event({
      key: `edit-${rel}-${Date.now()}-${Math.random()}`, kind: "tool", source: "stream", parserVersion: "t", availability: "recorded",
      tool: { name: "Edit", input: JSON.stringify({ file_path: abs, old_string: "old", new_string: "new" }), output: "ok", status: "completed" },
    });
  };
  const edit = () => editFile("apps/web/public/composer.css", `.composer { color: #222; } /* ${Date.now()} */\n`);
  return { dir, ws, driver, mgr, pid, edit, editFile, cleanup: async () => { mgr.shutdown(); await tick(40); rmSync(dir, { recursive: true, force: true }); } };
}

describe("宿主界面证据流程：回合末按真实改动目标触发、平台来源补送、不强塞无关首页图", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

  it.each(["codex", "pi"] as const)("runtime=%s 先改 i18n-en.js 再改 sample-book：中途不抢跑，回合末汇总真实目标并走平台补救通过 R1", async (kind) => {
    const ctx = await setup(kind);
    cleanups.push(ctx.cleanup);
    const seenFiles: string[][] = [];
    ctx.mgr.setUiEvidenceRunner(async (options) => {
      seenFiles.push([...options.changedFiles]);
      const { shots, rows } = stubShots(options.root, options.sessionId);
      const table = tableFor(options.root, options.sessionId, rows);
      return {
        status: "ok", mode: "screenshots", files: options.changedFiles, appId: "sample-book", route: "/",
        shots, images: shots.map((s) => s.rel), table, markdown: table,
        previewUrl: PREVIEW_URL, preview: { url: PREVIEW_URL, appId: "sample-book" },
        injection: `【宿主界面改动截图证据（自动生成）】\n目标页面：sample-book · /\n本会话预览地址：${PREVIEW_URL}\n环境变量 PI_PREVIEW_URL=${PREVIEW_URL}\n${table}`,
      };
    });
    // 先写 i18n-en.js，再写 sample-book/styles.css：回合中途不应抢跑锁死 heji-web
    ctx.editFile("apps/web/public/i18n-en.js", "window.I18N = { a: 'b' };\n");
    await tick(60);
    expect(seenFiles).toHaveLength(0);
    ctx.editFile("apps/sample-book/styles.css", ".pb { color: #222; }\n");
    await tick(60);
    expect(seenFiles).toHaveLength(0);
    expect(ctx.driver.turns[0]!.args.roleInstructions ?? "").toContain("宿主界面证据流程");

    // 回合结束：未附对照表 → 宿主按本轮完整改动文件触发截图（不含 i18n-en.js，只含 sample-book）
    ctx.driver.turns[0]!.sink.event({ key: "msg-1", kind: "message", role: "assistant", text: "已修改示例手册样式。", source: "stream", parserVersion: "t", availability: "recorded" });
    ctx.driver.turns[0]!.finish({ status: "completed" });
    await until(() => ctx.driver.turns.length === 2, 10000);
    expect(seenFiles).toEqual([["apps/sample-book/styles.css"]]);

    // 补救轮以平台来源发出，带 PI_PREVIEW_URL 与宿主表格，不再另排 outbox 重复消息
    expect(ctx.mgr.store.binding(ctx.pid)!.outbox ?? []).toHaveLength(0);
    const turn2 = ctx.mgr.store.binding(ctx.pid)!.turns[1]!;
    expect(turn2.origin?.kind).toBe("harness");
    expect(ctx.driver.turns[1]!.args.env?.PI_PREVIEW_URL).toBe(PREVIEW_URL);
    expect(ctx.driver.turns[1]!.args.prompt).toContain(`本会话预览地址：${PREVIEW_URL}`);

    const events = ctx.mgr.store.events(ctx.pid);
    const receipts = events.filter((e) => e.source === "platform" && e.tool?.name === "ui_evidence.receipt");
    expect(receipts.length).toBeGreaterThanOrEqual(3);
    const notice = events.find((e) => e.kind === "notice" && String(e.key).startsWith("ui-evidence:"));
    expect(notice?.injection?.text).toContain("| 维度 | 改前 | 改后 |");
    const table = notice!.injection!.text!.slice(notice!.injection!.text!.indexOf("| 维度 |"));

    // 模型在补救轮原样保留宿主表格图片行：R1 通过，不再发起额外空闲轮次
    ctx.driver.turns[1]!.sink.event({ key: "msg-2", kind: "message", role: "assistant", text: `${table}\n已按宿主证据核对。`, source: "stream", parserVersion: "t", availability: "recorded" });
    ctx.driver.turns[1]!.finish({ status: "completed" });
    await until(() => ctx.mgr.store.events(ctx.pid).some((e) => e.enforcement?.phase === "passed"), 8000);
    await tick(150);
    expect(ctx.driver.turns).toHaveLength(2);
    expect(ctx.mgr.store.binding(ctx.pid)!.outbox ?? []).toHaveLength(0);
  }, 25000);

  it("仅改 i18n-en.js 纯翻译词典：不触发宿主截图，也不触发 R1 补救", async () => {
    const ctx = await setup("codex");
    cleanups.push(ctx.cleanup);
    let calls = 0;
    ctx.mgr.setUiEvidenceRunner(async () => { calls++; return { status: "none", files: [] }; });
    ctx.editFile("apps/web/public/i18n-en.js", "window.I18N = { k: 'v' };\n");
    ctx.driver.turns[0]!.sink.event({ key: "msg-i18n", kind: "message", role: "assistant", text: "已补齐英文词条。", source: "stream", parserVersion: "t", availability: "recorded" });
    ctx.driver.turns[0]!.finish({ status: "completed" });
    await until(() => ctx.mgr.store.binding(ctx.pid)!.status === "idle", 8000);
    await tick(150);
    expect(calls).toBe(0);
    expect(ctx.driver.turns).toHaveLength(1);
    expect(ctx.mgr.store.events(ctx.pid).some((e) => e.enforcement?.phase === "failed")).toBe(false);
  }, 20000);

  it("dev server 不可用：回合末一次产出 fallback 证据并写明请勿重试，后续不再重复启动预览", async () => {
    const ctx = await setup("codex");
    cleanups.push(ctx.cleanup);
    let calls = 0;
    ctx.mgr.setUiEvidenceRunner(async (options) => {
      calls++;
      const { shots, rows } = stubShots(options.root, options.sessionId, "fallback-");
      const table = tableFor(options.root, options.sessionId, rows);
      const reason = "预览起不来：端口被占用或页面需要登录态";
      return {
        status: "ok", mode: "fallback", fallback: true, files: options.changedFiles, appId: "heji-web",
        shots, images: shots.map((s) => s.rel), table, markdown: table, reason,
        injection: `【宿主界面改动截图证据（fallback）】已用 fallback 证据，请勿重试启动预览\n${reason}\n${table}`,
      };
    });
    ctx.edit();
    ctx.edit();
    await tick(60);
    expect(calls).toBe(0);
    ctx.driver.turns[0]!.sink.event({ key: "msg-0", kind: "message", role: "assistant", text: "已修改。", source: "stream", parserVersion: "t", availability: "recorded" });
    ctx.driver.turns[0]!.finish({ status: "completed" });
    await until(() => ctx.driver.turns.length === 2, 10000);
    expect(calls).toBe(1);
    expect(ctx.driver.turns[1]!.args.prompt).toContain("已用 fallback 证据，请勿重试启动预览");
    expect(ctx.driver.turns[1]!.args.prompt).toContain("fallback-mobile-light-before.png");
    expect(ctx.driver.turns[1]!.args.env?.PI_PREVIEW_URL).toBeUndefined();
    const notice = ctx.mgr.store.events(ctx.pid).find((e) => e.kind === "notice" && String(e.key).startsWith("ui-evidence:"));
    expect(notice?.injection?.text).toContain("已用 fallback 证据，请勿重试启动预览");
    const table = notice!.injection!.text!.slice(notice!.injection!.text!.indexOf("| 维度 |"));
    ctx.driver.turns[1]!.sink.event({ key: "msg-fb", kind: "message", role: "assistant", text: table, source: "stream", parserVersion: "t", availability: "recorded" });
    ctx.driver.turns[1]!.finish({ status: "completed" });
    await until(() => ctx.mgr.store.events(ctx.pid).some((e) => e.enforcement?.phase === "passed"), 8000);
    expect(calls).toBe(1);
    expect(ctx.driver.turns).toHaveLength(2);
  }, 20000);

  it("真实生成失败不冒充空 fallback 成功", async () => {
    const ctx = await setup("codex"); cleanups.push(ctx.cleanup);
    ctx.mgr.setUiEvidenceRunner(async () => { throw new Error("capture unavailable"); });
    ctx.edit();
    ctx.driver.turns[0]!.sink.event({ key: "msg-fail", kind: "message", role: "assistant", text: "已修改。", source: "stream", parserVersion: "t", availability: "recorded" });
    ctx.driver.turns[0]!.finish({ status: "completed" });
    await until(() => ctx.mgr.store.events(ctx.pid).some(e => e.text?.includes("截图生成失败")), 8000);
    expect(ctx.mgr.store.events(ctx.pid).some(e => e.key === "ui-evidence:1")).toBe(false);
    expect(ctx.mgr.store.events(ctx.pid).some(e => e.text?.includes("capture unavailable"))).toBe(true);
  }, 20000);

  it("补送队列以已登记平台来源 harness.ui-evidence 发出（绝不冒充用户气泡），失败保留并在重启后按固定键去重", async () => {
    const ctx = await setup("codex"); cleanups.push(ctx.cleanup);
    const internal = ctx.mgr as any;
    ctx.driver.turns[0]!.finish({ status: "completed" });
    await until(() => ctx.mgr.store.binding(ctx.pid)!.status === "idle", 8000);

    // 1. 失败保留 pending，重启后恢复并真实入队：验证 origin 为 harness.ui-evidence 而非 user.send
    internal.uiEvidencePending.set(ctx.pid, "【宿主界面改动截图证据（自动生成）】\nsaved table");
    internal.uiEvidenceStatus(ctx.pid, 1, "pending", "截图已生成，待补送。", "【宿主界面改动截图证据（自动生成）】\nsaved table");
    const enqueue = ctx.mgr.enqueueMessage.bind(ctx.mgr);
    let attempts = 0;
    ctx.mgr.enqueueMessage = () => { attempts++; throw new Error("queue unavailable"); };
    internal.flushUiEvidenceDelivery();
    expect(attempts).toBe(1);
    expect(internal.uiEvidencePending.get(ctx.pid)).toBe("【宿主界面改动截图证据（自动生成）】\nsaved table");
    ctx.mgr.enqueueMessage = enqueue;
    ctx.mgr.shutdown();

    const driver2 = new FakeDriver("codex");
    const restored = new RuntimeSessionManager({ dataDir: join(ctx.dir, "data"), drivers: { codex: driver2 }, skipRecovery: true });
    try {
      expect((restored as any).uiEvidencePending.get(ctx.pid)).toBe("【宿主界面改动截图证据（自动生成）】\nsaved table");
      (restored as any).flushUiEvidenceDelivery();
      (restored as any).flushUiEvidenceDelivery();
      expect((restored as any).uiEvidencePending.has(ctx.pid)).toBe(false);
      await until(() => driver2.turns.length === 1, 8000);
      const sentEvents = restored.store.events(ctx.pid).filter((e) => e.kind === "message" && e.role === "user");
      const deliveryEvent = sentEvents.at(-1)!;
      expect(deliveryEvent.origin).toMatchObject({ kind: "harness", producer: "harness.ui-evidence", channel: "in-process", verified: true });
      expect(isUserAuthored(deliveryEvent)).toBe(false);
      expect(isHarnessMessage(deliveryEvent)).toBe(true);
      // 平台补送不占新的用户展示轮次
      expect(deliveryEvent.displayTurnNo).toBe(1);
      expect(restored.store.events(ctx.pid).filter(e => e.text === "截图已进入持久化补送队列。")).toHaveLength(1);
    } finally { restored.shutdown(); }
  }, 20000);

  it("未挂载到任何页面的前端改动（status=none, unmounted=true）：宿主不截废图，R1 自动跳过且不发起补救轮次", async () => {
    const ctx = await setup("codex");
    cleanups.push(ctx.cleanup);
    let calls = 0;
    ctx.mgr.setUiEvidenceRunner(async (options) => {
      calls++;
      return {
        status: "none",
        unmounted: true,
        files: options.changedFiles,
        appId: "heji-web",
        reason: "改动的前端代码经源码反向引用链追踪未挂载到任何页面，无需截对照图",
      };
    });
    ctx.edit();
    ctx.driver.turns[0]!.sink.event({ key: "msg-unmounted", kind: "message", role: "assistant", text: "已完成 P0 组件与单测（尚未挂载到页面）。", source: "stream", parserVersion: "t", availability: "recorded" });
    ctx.driver.turns[0]!.finish({ status: "completed" });
    await until(() => ctx.mgr.store.binding(ctx.pid)!.status === "idle", 8000);
    await tick(150);
    expect(calls).toBe(1);
    expect(ctx.driver.turns).toHaveLength(1);
    const events = ctx.mgr.store.events(ctx.pid);
    expect(events.some((e) => e.key === "ui-evidence:1")).toBe(false);
    expect(events.some((e) => e.enforcement?.phase === "failed")).toBe(false);
    const skipped = events.find((e) => e.enforcement?.phase === "skipped");
    expect(skipped?.text).toContain("未挂载到任何页面");
    // 不遗留悬空 running 状态（避免重启误报）
    const delivery = events.filter((e) => e.parserVersion === "ui-evidence-delivery@1");
    expect(delivery.at(-1)?.key).toMatch(/:settled$/);
  }, 20000);

  it("无法静态定位到单一页面（status=none, unmounted=false）：宿主不强塞无关图，只提供预览地址交由 Agent 验收", async () => {
    const ctx = await setup("codex");
    cleanups.push(ctx.cleanup);
    ctx.mgr.setUiEvidenceRunner(async (options) => ({
      status: "none",
      unmounted: false,
      files: options.changedFiles,
      appId: "heji-web",
      previewUrl: PREVIEW_URL,
      preview: { url: PREVIEW_URL, appId: "heji-web" },
      reason: "改动影响全站公共壳，无法静态映射到单一默认页",
    }));
    ctx.edit();
    ctx.driver.turns[0]!.sink.event({ key: "msg-global", kind: "message", role: "assistant", text: "已修改公共样式。", source: "stream", parserVersion: "t", availability: "recorded" });
    ctx.driver.turns[0]!.finish({ status: "completed" });
    await until(() => ctx.driver.turns.length === 2, 10000);
    const events = ctx.mgr.store.events(ctx.pid);
    // 宿主不注入任何废图对照表，但为补救轮注入预览地址 PI_PREVIEW_URL
    expect(events.some((e) => e.key === "ui-evidence:1")).toBe(false);
    expect(ctx.driver.turns[1]!.args.env?.PI_PREVIEW_URL).toBe(PREVIEW_URL);
    expect(ctx.driver.turns[1]!.args.prompt).toContain(PREVIEW_URL);
    expect(ctx.driver.turns[1]!.args.prompt).toContain("不强塞无关默认页图");
    // Agent 自己用 platform_browser 截的图放进表格即可通过 R1，不强绑任何宿主图片
    const agentTable = "| 维度 | 改前 | 改后 |\n| --- | --- | --- |\n| 手机浅色 390 | `.platform-browser/s/before.png` | `.platform-browser/s/after.png` |";
    ctx.driver.turns[1]!.sink.event({ key: "msg-agent-shots", kind: "message", role: "assistant", text: agentTable, source: "stream", parserVersion: "t", availability: "recorded" });
    ctx.driver.turns[1]!.finish({ status: "completed" });
    await until(() => ctx.mgr.store.events(ctx.pid).some((e) => e.enforcement?.phase === "passed"), 8000);
    expect(ctx.driver.turns).toHaveLength(2);
  }, 20000);
});
