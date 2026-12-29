import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activateRevision, createDraftRevision, digestOfAssets, listRevisions } from "../../../scripts/lib/design-revisions.mjs";
import { DESIGN_CONTEXT_MARK } from "../src/design-drift.js";
import { MAX_CONTEXT_APPS, digestOfSnapshot, designRevisionSigned, renderDesignAppSection, renderDesignRevisionChange, resolveDesignContext, revisionStoreRoot, type DesignContextResolution } from "../src/design-context.js";
import type { SessionDesignGrant } from "../src/design-grants.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { FakeDriver, tick, until } from "./fake-driver.js";

const DESIGN_MD = `---
version: alpha
name: 合成设计系统
colors:
  primary: "#123456"
typography:
  body:
    fontSize: 14px
---

## Overview

合成用。
`;

const REGISTRY = {
  schemaVersion: 3,
  targets: [
    { appId: "heji-web", name: "主应用", workspace: "apps/web", primaryCss: "apps/web/public/styles.css", adapterId: "heji-web", mode: "enforced", tier: "core" },
    { appId: "policy-book", name: "政策手册", workspace: "apps/policy-book", primaryCss: "apps/policy-book/styles.css", adapterId: "static-site", mode: "advisory" },
    { appId: "off-app", name: "关掉的应用", workspace: "apps/off-app", adapterId: "generic-web", mode: "off" },
  ],
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("design context: 生效合同解析", () => {
  let dir: string, root: string, dataDir: string, storeRoot: string;
  const put = (rel: string, text = "x") => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  const draft = (appId: string, overrides: Partial<{ expectedRevision: string | null }> = {}) => createDraftRevision({
    repoRoot: root, storeRoot, appId, assets: { ".design/DESIGN.md": DESIGN_MD },
    source: "existing", sourceRefs: [], authority: "legacy-source", ...overrides,
  });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rt-design-context-"));
    root = join(dir, "repo");
    dataDir = join(dir, "data");
    mkdirSync(join(root, "skills/platform/ui-design-refinement"), { recursive: true });
    writeFileSync(join(root, "skills/platform/ui-design-refinement/targets.json"), JSON.stringify(REGISTRY));
    put("apps/web/.design/design-tokens.css", ":root{--text:#000}");
    put("apps/web/public/styles.css", "a{color:var(--text)}");
    put("apps/policy-book/.design/design-tokens.css", ":root{--paper:#fff}");
    put("apps/policy-book/styles.css", "a{color:var(--paper)}");
    put("docs/design/components/controls.md", "# 控件");
    put("docs/design/components/navigation.md", "# 导航");
    put("docs/design/patterns/in-page-tabs.md", "# 标签页");
    mkdirSync(dataDir, { recursive: true });
    storeRoot = revisionStoreRoot(dataDir);
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("尚未签发的应用遵循工作区 DESIGN.md 权威，不把生成物当来源", () => {
    put("skills/platform/ui-design-refinement/targets.json", JSON.stringify({ ...REGISTRY, targets: [{ ...REGISTRY.targets[1], tokenAuthority: "design-md" }] }));
    put("apps/policy-book/.design/DESIGN.md", DESIGN_MD);
    const result = resolveDesignContext(root, { storeRoot, appIds: ["policy-book"] });
    expect(result.contexts[0]).toMatchObject({ state: "unversioned", authority: "design-md", tokenEntries: ["apps/policy-book/.design/DESIGN.md"] });
    expect(renderDesignAppSection(result)).toContain("不要手改 .design/design-tokens.css");
  });

  it("DESIGN.md 权威的生效应用：入口是 DESIGN.md，并明确「改 DESIGN.md 再 generate，别手改生成的 CSS」；遗留权威与未签发的应用不带这句", () => {
    const made = draft("policy-book", { authority: "design-md" } as never);
    activateRevision({ storeRoot, appId: "policy-book", revision: made.revision, expectedRevision: null, approvedBy: "张三" });
    put("apps/policy-book/.design/DESIGN.md", DESIGN_MD);
    put("apps/policy-book/.design/token-map.json", "{}");
    const withHeji = draft("heji-web"); activateRevision({ storeRoot, appId: "heji-web", revision: withHeji.revision, expectedRevision: null, approvedBy: "张三" });
    const resolution = resolveDesignContext(root, { storeRoot });
    const book = resolution.contexts.find((c) => c.appId === "policy-book")!;
    expect(book.authority).toBe("design-md");
    expect(book.tokenEntries).toEqual(["apps/policy-book/.design/DESIGN.md", "apps/policy-book/.design/token-map.json"]);
    const text = renderDesignAppSection(resolution);
    const line = (id: string) => text.split("\n").find((l) => l.startsWith(`- ${id}`))!;
    expect(line("policy-book")).toContain("node scripts/design-md.mjs generate --app policy-book --write");
    expect(line("policy-book")).toContain("不要手改 .design/design-tokens.css");
    expect(line("heji-web")).not.toContain("generate --app");
  });

  it("存储根与 revision 表同口径：flat 与 apps 布局都指到同一个位置", () => {
    expect(revisionStoreRoot(dataDir)).toBe(join(dataDir, "ui-refinement", "design-revisions"));
    const appsData = join(dir, "data-apps");
    mkdirSync(appsData, { recursive: true });
    writeFileSync(join(appsData, ".data-layout"), "apps\n");
    expect(revisionStoreRoot(appsData)).toBe(join(appsData, "apps", "shell", "ui-refinement", "design-revisions"));
  });

  it("读到脚本侧写入的生效 revision（摘要、批准人、审计同源）", () => {
    const made = draft("heji-web");
    activateRevision({ storeRoot, appId: "heji-web", revision: made.revision, expectedRevision: null, approvedBy: "张三" });
    const resolution = resolveDesignContext(root, { storeRoot });
    const context = resolution.contexts.find((c) => c.appId === "heji-web")!;
    expect(context.state).toBe("active");
    expect(context.revision).toMatchObject({ revision: "r0001", digest: made.digest, approvedBy: "张三" });
    expect(designRevisionSigned(context)).toBe(true);
    expect(context.authority).toBe("legacy-source");
    // 摘要算法两边必须字节一致，否则「存档被改动」的判断会各说一套
    expect(digestOfSnapshot({ ".design/DESIGN.md": DESIGN_MD })).toBe(digestOfAssets({ ".design/DESIGN.md": DESIGN_MD }));
  });

  it("未签发时说清楚「还没生效」，不给假批准", () => {
    const context = resolveDesignContext(root, { storeRoot }).contexts.find((c) => c.appId === "heji-web")!;
    expect(context.state).toBe("unversioned");
    expect(context.revision).toBeNull();
    expect(designRevisionSigned(context)).toBe(false);
    const line = renderDesignAppSection({ contexts: [context], warnings: [], fingerprint: "f", storeRoot });
    expect(line).toContain("尚未签发");
    expect(line).toContain("不得声称");
    expect(line).not.toMatch(/由 \S+ 批准/);
  });

  it("存档被改动或指针悬空都降级成 stale，不按已批准执行", () => {
    const made = draft("heji-web");
    activateRevision({ storeRoot, appId: "heji-web", revision: made.revision, expectedRevision: null, approvedBy: "张三" });
    const file = join(storeRoot, "heji-web", "r0001.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    record.snapshot[".design/DESIGN.md"] = DESIGN_MD.replace("#123456", "#ffffff");
    writeFileSync(file, JSON.stringify(record, null, 2));
    const stale = resolveDesignContext(root, { storeRoot }).contexts.find((c) => c.appId === "heji-web")!;
    expect(stale.state).toBe("stale");
    expect(stale.revision).toBeNull();
    expect(stale.warnings.join()).toContain("摘要对不上");
    expect(designRevisionSigned(stale)).toBe(false);
    expect(renderDesignAppSection({ contexts: [stale], warnings: [], fingerprint: "f", storeRoot })).toContain("校验不通过");

    rmSync(join(storeRoot, "heji-web", "r0001.json"));
    const missing = resolveDesignContext(root, { storeRoot }).contexts.find((c) => c.appId === "heji-web")!;
    expect(missing.state).toBe("stale");
    expect(missing.warnings.join()).toContain("存档读不到");
  });

  it("token 入口只列真实存在的文件，组件/模式索引取应用自己的目录（没有再回平台文档）", () => {
    const context = resolveDesignContext(root, { storeRoot }).contexts.find((c) => c.appId === "heji-web")!;
    expect(context.tokenEntries).toEqual(["apps/web/.design/design-tokens.css", "apps/web/public/styles.css"]);
    expect(context.components).toEqual({ entry: "docs/design/components", count: 2 });
    expect(context.patterns).toEqual({ entry: "docs/design/patterns", count: 1 });
    put("apps/web/.design/components/button.md", "# 按钮");
    const withApp = resolveDesignContext(root, { storeRoot }).contexts.find((c) => c.appId === "heji-web")!;
    expect(withApp.components).toEqual({ entry: "apps/web/.design/components", count: 1 });

    rmSync(join(root, "apps/policy-book/.design/design-tokens.css"));
    rmSync(join(root, "apps/policy-book/styles.css"));
    const bare = resolveDesignContext(root, { storeRoot }).contexts.find((c) => c.appId === "policy-book")!;
    expect(bare.tokenEntries).toEqual([]);
    expect(bare.warnings.join()).toContain("找不到 token 入口");
  });

  it("旧 mode=off 的应用也展开；指定 appIds 时就只展开这些，未登记的给明确告警", () => {
    const all = resolveDesignContext(root, { storeRoot });
    expect(all.contexts.map((c) => c.appId)).toEqual(["heji-web", "policy-book", "off-app"]);
    expect(resolveDesignContext(root, { storeRoot, appIds: [] }).contexts).toEqual([]);
    const only = resolveDesignContext(root, { storeRoot, appIds: ["policy-book"] });
    expect(only.contexts.map((c) => c.appId)).toEqual(["policy-book"]);
    const unknown = resolveDesignContext(root, { storeRoot, appIds: ["ghost-app", "off-app"] });
    expect(unknown.contexts.map((c) => c.appId)).toEqual(["off-app"]);
    expect(unknown.warnings.join()).toContain("ghost-app");
  });

  it("没有注册表 / 没给存储位置时都明确说明，而不是假装有合同", () => {
    const none = resolveDesignContext(join(dir, "empty-repo"));
    expect(none.contexts).toEqual([]);
    expect(none.reason).toContain("没有应用注册表");
    const noStore = resolveDesignContext(root);
    expect(noStore.warnings.join()).toContain("没有提供 revision 表位置");
    expect(noStore.contexts.every((c) => c.state === "unversioned")).toBe(true);
  });

  it("展开数量有上限，超出的报个数而不是静默丢", () => {
    const many = { schemaVersion: 3, targets: Array.from({ length: MAX_CONTEXT_APPS + 2 }, (_, i) => ({ appId: `app-${i}`, workspace: `apps/app-${i}`, adapterId: "generic-web", mode: "advisory" })) };
    writeFileSync(join(root, "skills/platform/ui-design-refinement/targets.json"), JSON.stringify(many));
    expect(resolveDesignContext(root, { storeRoot }).contexts).toHaveLength(MAX_CONTEXT_APPS);
    expect(resolveDesignContext(root, { storeRoot, appIds: many.targets.map((a) => a.appId) }).contexts).toHaveLength(MAX_CONTEXT_APPS + 2);
  });

  it("合同变了才提醒：同一版本不重复，重新签发给一条 from → to", () => {
    const empty = resolveDesignContext(root, { storeRoot });
    const a = draft("heji-web");
    activateRevision({ storeRoot, appId: "heji-web", revision: a.revision, expectedRevision: null, approvedBy: "张三" });
    const first = resolveDesignContext(root, { storeRoot });
    expect(renderDesignRevisionChange(empty, first)).toContain("heji-web 未签发 → r0001");
    expect(renderDesignRevisionChange(first, first)).toBeUndefined();
    const b = draft("heji-web", { expectedRevision: "r0001" });
    activateRevision({ storeRoot, appId: "heji-web", revision: b.revision, expectedRevision: "r0001", approvedBy: "李四" });
    const second = resolveDesignContext(root, { storeRoot });
    expect(renderDesignRevisionChange(first, second)).toContain("heji-web r0001 → r0002");
    expect(second.fingerprint).not.toBe(first.fingerprint);
    expect(listRevisions(storeRoot, "heji-web").activeRevision).toBe("r0002");
  });

  it("超出预算只精简说明，保留每个实际加载的应用与版本", () => {
    const long = (appId: string): DesignContextResolution["contexts"][number] => ({
      appId, workspace: `apps/${appId}`, mode: "enforced", adapterId: "generic-web", policyVersion: "v1",
      revision: null, state: "unversioned", authority: "legacy-source",
      tokenEntries: Array.from({ length: 6 }, (_, i) => `apps/${appId}/.design/very-long-token-file-name-${i}.css`),
      components: { entry: "docs/design/components", count: 6 }, patterns: { entry: "docs/design/patterns", count: 4 },
      warnings: [], fingerprint: `${appId}@-:unversioned`,
    });
    const text = renderDesignAppSection({ contexts: [long("a"), long("b"), long("c"), long("d")], warnings: [], fingerprint: "f", storeRoot });
    expect(text.length).toBeLessThanOrEqual(1500);
    expect(text).toContain("已按预算精简");
    for (const id of ["a", "b", "c", "d"]) expect(text).toContain(`- ${id}：尚未签发 revision`);
    expect(text).toContain("design-revisions.mjs list");
  });
});

describe("manager: 生效设计上下文注入", () => {
  let dir: string, ws: string, dataDir: string, storeRoot: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  const put = (rel: string, text = "x") => { mkdirSync(dirname(join(ws, rel)), { recursive: true }); writeFileSync(join(ws, rel), text); };
  const draft = () => createDraftRevision({
    repoRoot: ws, storeRoot, appId: "heji-web", assets: { ".design/DESIGN.md": DESIGN_MD },
    source: "existing", sourceRefs: [], authority: "legacy-source",
  });
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-design-ctx-mgr-"));
    ws = join(dir, "work");
    dataDir = join(dir, "data");
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(dir, "targets.json"), JSON.stringify(REGISTRY));
    mkdirSync(join(ws, "skills/platform/ui-design-refinement"), { recursive: true });
    writeFileSync(join(ws, "skills/platform/ui-design-refinement/targets.json"), JSON.stringify(REGISTRY));
    put("apps/web/.design/design-tokens.css", ":root{--text:#000}");
    put("apps/web/public/styles.css", "a{color:var(--text)}");
    put("docs/design/components/controls.md");
    storeRoot = revisionStoreRoot(join(dataDir, "shell-data"));
    driver = new FakeDriver("codex");
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "rt"), drivers: { codex: driver }, skipRecovery: true, designRevisionsRoot: storeRoot });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test");
    await mgr.probe("codex");
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });

  const start = async (prompt = "把主应用按钮改成圆角") => {
    const { session } = await mgr.create({ idempotencyKey: "dc-create-1", runtimeKind: "codex", workspace: ws, title: "t", prompt, confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    await until(() => driver.turns.length === 1);
    return session.platformSessionId;
  };

  it("普通问答目录只读借用平台合同，设计稿和工作区仍在原目录", async () => {
    const made = draft();
    activateRevision({ storeRoot, appId: "heji-web", revision: made.revision, expectedRevision: null, approvedBy: "张三" });
    mgr.shutdown();
    const root = join(ws, "skills/platform");
    ws = join(dir, "Documents");
    mkdirSync(ws);
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "rt-qa"), drivers: { codex: driver }, skipRecovery: true, designRevisionsRoot: storeRoot, platformSkills: { root } });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test");
    await mgr.probe("codex");
    const pid = await start("给主应用出一个设计稿");
    expect(mgr.store.binding(pid)?.workspace).toBe(ws);
    expect(mgr.store.events(pid).find(e => e.key === "platform-design:1")?.injection?.apps).toBe("heji-web r0001");
    expect(driver.turns[0]!.args.prompt).toContain("只读");
  });

  it("首轮注入就把「哪个应用哪一版合同在生效」和 token 入口带给模型", async () => {
    const made = draft();
    activateRevision({ storeRoot, appId: "heji-web", revision: made.revision, expectedRevision: null, approvedBy: "张三" });
    const pid = await start();
    const prompt = driver.turns[0]!.args.prompt;
    expect(prompt.startsWith(DESIGN_CONTEXT_MARK)).toBe(true);
    expect(prompt).toContain("设计合同（生效版本以平台记录为准");
    expect(prompt).toContain("heji-web");
    expect(prompt).toContain("生效 r0001");
    expect(prompt).toContain("apps/web/.design/design-tokens.css");
    expect(prompt).toContain("docs/design/components");
    expect(prompt).toContain("由 张三 批准");
    const notice = mgr.store.events(pid).find((e) => e.key === "platform-design:1");
    expect(notice?.injection?.apps).toBe("heji-web r0001");
    expect(notice?.injection?.text).toContain("heji-web");
    expect(prompt).not.toContain("- policy-book");
  }, 60000);

  it("目标不明时只注入通用入口，日志和通知都不列应用合同", async () => {
    const rows: Array<Record<string, unknown>> = [];
    mgr.setDesignJournal((r) => rows.push(r as never));
    const pid = await start("把按钮改成圆角");
    expect(driver.turns[0]!.args.prompt).toContain(DESIGN_CONTEXT_MARK);
    expect(driver.turns[0]!.args.prompt).not.toContain("设计合同（");
    expect(driver.turns[0]!.args.prompt).not.toContain("policy-book");
    expect(mgr.store.events(pid).find((e) => e.key === "platform-design:1")?.injection?.apps).toBeUndefined();
    expect(rows.find((r) => r.kind === "context")).toMatchObject({ apps: [] });
  }, 60000);

  it("后续点名新目标会补载对应合同，跨应用切换不混入主应用", async () => {
    const pid = await start("把按钮改成圆角");
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await mgr.sendTurn(pid, { idempotencyKey: "dc-target-2", prompt: "调整政策手册的按钮", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.prompt).toContain("- policy-book（政策手册）");
    expect(driver.turns[1]!.args.prompt).not.toContain("- heji-web");
    expect(mgr.store.events(pid).find((e) => e.key === "platform-design:2")?.injection?.apps).toBe("policy-book 未签发");
  }, 60000);

  it("实际改动可补载目标；同合同精简提醒不冒充重新加载", async () => {
    const rows: Array<Record<string, unknown>> = [];
    mgr.setDesignJournal((r) => rows.push(r as never));
    mgr.setDesignDriftChecker(() => []);
    const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: ws });
    git("init", "-q"); git("add", "."); git("commit", "-qm", "fixture");
    const pid = await start("把按钮改成圆角");
    put("apps/web/public/styles.css", "a{color:var(--accent)}");
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await mgr.sendTurn(pid, { idempotencyKey: "dc-files-2", prompt: "继续", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.prompt).toContain("- heji-web（主应用）");
    expect(driver.turns[1]!.args.prompt).not.toContain("- policy-book");
    put("apps/web/public/styles.css", "a{color:var(--muted)}");
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    await mgr.sendTurn(pid, { idempotencyKey: "dc-files-3", prompt: "继续", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 3);
    expect(driver.turns[2]!.args.prompt).not.toContain("设计合同（");
    expect(mgr.store.events(pid).find((e) => e.key === "platform-design:3")?.injection?.apps).toBeUndefined();
    expect(rows.find((r) => r.kind === "context" && r.turnNo === 3)).toMatchObject({ mode: "reminder", apps: [] });
  }, 60000);

  it("同时点名多个应用时只加载这些，路径中的应用名不得误匹配更长目录", async () => {
    const pid = await start("调整 apps/web/public/styles.css 和政策手册的按钮");
    expect(mgr.store.events(pid).find((e) => e.key === "platform-design:1")?.injection?.apps).toBe("heji-web 未签发、policy-book 未签发");
    expect(driver.turns[0]!.args.prompt).not.toContain("- off-app");
  }, 60000);

  it("相似 appId 或目录名不能当作明确目标", async () => {
    const pid = await start("调整 apps/web-other/styles.css 和 policy-book-extra 的按钮");
    expect(driver.turns[0]!.args.prompt).not.toContain("设计合同（");
    expect(mgr.store.events(pid).find((e) => e.key === "platform-design:1")?.injection?.apps).toBeUndefined();
  }, 60000);

  it("没有生效 revision 时如实说未签发，不说已批准", async () => {
    const pid = await start();
    const prompt = driver.turns[0]!.args.prompt;
    expect(prompt).toContain("尚未签发");
    expect(prompt).not.toContain("由 张三 批准");
    expect(mgr.store.events(pid).find((e) => e.key === "platform-design:1")?.injection?.apps).toBe("heji-web 未签发");
  }, 60000);

  it("同一会话里合同换了，下一轮界面任务补一条 from → to 的变更提示", async () => {
    const made = draft();
    activateRevision({ storeRoot, appId: "heji-web", revision: made.revision, expectedRevision: null, approvedBy: "张三" });
    const pid = await start();
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);
    // 改过界面文件后，下一轮走「提醒」分支；此时平台签发了新版本
    put("apps/web/public/styles.css", "a{color:var(--accent)}");
    const second = draft();
    activateRevision({ storeRoot, appId: "heji-web", revision: second.revision, expectedRevision: "r0001", approvedBy: "李四" });
    await mgr.sendTurn(pid, { idempotencyKey: "dc-turn-2", prompt: "再调整一下主应用按钮", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    const prompt2 = driver.turns[1]!.args.prompt;
    expect(prompt2).toContain("设计合同已更新：heji-web r0001 → r0002");
    expect(prompt2).toContain(DESIGN_CONTEXT_MARK);
  }, 60000);
});

describe("manager: 界面改动授权（确认高保真稿）", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  const grant = (patch: Partial<SessionDesignGrant> = {}): SessionDesignGrant => ({
    id: "dgabc123", appId: "policy-book", appName: "政策手册", runId: "ui-20261210-1000-ab12", direction: "B", directionName: "温和卡片",
    confirmedAt: "2026-12-10T10:00:00.000Z", contract: { state: "pending", revision: null, changes: 2 }, valid: true,
    status: "合同改动 2 处待生效：改完代码、和确认的一致后自动生效", changeLines: ["colors.accent → #0a7", "rounded.card → 12px"], ...patch,
  });
  let grants: SessionDesignGrant[];
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-design-grant-mgr-"));
    ws = join(dir, "work");
    mkdirSync(join(ws, "skills/platform/ui-design-refinement"), { recursive: true });
    writeFileSync(join(ws, "skills/platform/ui-design-refinement/targets.json"), JSON.stringify(REGISTRY));
    driver = new FakeDriver("codex");
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "rt"), drivers: { codex: driver }, skipRecovery: true });
    mgr.updateSettings({ workspaceRoots: [ws] }, "test");
    await mgr.probe("codex");
    grants = [];
    mgr.setDesignGrantsProvider(() => grants);
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });

  it("会话详情带上授权；刚确认的授权在下一轮派发时告诉模型一次，之后不重复；失效的不告诉", async () => {
    const { session } = await mgr.create({ idempotencyKey: "dg-create-1", runtimeKind: "codex", workspace: ws, title: "t", prompt: "出个高保真稿", confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    const pid = session.platformSessionId;
    await until(() => driver.turns.length === 1);
    expect(mgr.sessionView(pid).designGrants).toBeUndefined();
    expect(driver.turns[0]!.args.prompt).not.toContain("界面改动授权");
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);

    grants = [grant(), grant({ id: "dgold999", appId: "heji-web", appName: "主应用", valid: false, status: "合同已换成第 4 版，这个授权失效" })];
    expect(mgr.sessionView(pid).designGrants?.map((g) => g.id)).toEqual(["dgabc123", "dgold999"]);

    await mgr.sendTurn(pid, { idempotencyKey: "dg-turn-2", prompt: "按这版改", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    const p2 = driver.turns[1]!.args.prompt;
    expect(p2).toContain("[平台：界面改动授权]");
    expect(p2).toContain("政策手册（policy-book） · 高保真稿 ui-20261210-1000-ab12 方案「温和卡片」 · 合同改动 2 处待生效");
    expect(p2).toContain("合同改动：colors.accent → #0a7");
    expect(p2).not.toContain("dgold999");
    expect(p2).not.toContain("主应用（heji-web）");
    expect(mgr.store.events(pid).some((e) => e.key.startsWith("platform-design-grant:dgabc123:"))).toBe(true);
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => mgr.store.binding(pid)!.status === "idle", 15000);

    await mgr.sendTurn(pid, { idempotencyKey: "dg-turn-3", prompt: "再微调", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 3);
    expect(driver.turns[2]!.args.prompt).not.toContain("[平台：界面改动授权]");
  }, 60000);
});
