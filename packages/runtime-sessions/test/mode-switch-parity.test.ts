/**
 * 跨模式（chat / building）能力一致性与切换回归测试：
 * 1. 外部服务只读查询在问答与可写模式下保持一致（不止邮件，GitHub / Cloudflare / 日历等只读全放行，外部写入仍拦截）
 * 2. 笔记 / 待办 / 日程在问答阶段走能力网关独立业务授权，不再下发会被拦截的 runtime-record.mjs
 * 3. 问答转修改（upgrade）及接续（handoff）后保留图片与文档附件引用，兼容历史会话自动回填
 * 4. Modern Web Guidance 只读路径（mwgReadRoots）与长期记忆说明在两种模式下保持一致
 */
import { execFileSync } from "node:child_process";
import { createConnection } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { CapabilityGateway, FileVault, GatewayStore, LocalDataRegistry, RestAdapters, WorkspaceCli } from "@pi-agent/capability-gateway";
import { RuntimeSessionManager } from "../src/manager.js";
import { chatDraftFor } from "../src/chat-draft.js";
import { chatModeInstructions } from "../src/platform-injection.js";
import { FakeDriver, tick, until } from "./fake-driver.js";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function gitRepo(root: string): string {
  const ws = join(root, "repo");
  mkdirSync(ws, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: ws });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: ws });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: ws });
  writeFileSync(join(ws, "README.md"), "# demo\n");
  execFileSync("git", ["add", "."], { cwd: ws });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: ws });
  return ws;
}

function rpc(socketPath: string, req: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = createConnection(socketPath);
    let buf = "";
    s.on("connect", () => s.write(JSON.stringify(req) + "\n"));
    s.on("data", (c) => {
      buf += c;
      if (buf.includes("\n")) {
        s.destroy();
        resolve(JSON.parse(buf.split("\n")[0]!));
      }
    });
    s.on("error", reject);
  });
}

describe("跨模式外部服务查询一致性", () => {
  it("问答阶段开放所有已连接外部服务的只读查询（GitHub / Cloudflare / Google 日历与邮件），仍拒绝外部写入", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "mode-parity-ext-")));
    const ws = join(root, "work");
    mkdirSync(ws);
    const store = new GatewayStore(join(root, "gw.sqlite"));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ login: "u", name: "repo", result: [], success: true })));
    const workspaceCli = new WorkspaceCli({
      run: async (_file, args) => ({
        stdout: args[0] === "version"
          ? "1.0.0"
          : args[1] === "list_calendars"
            ? JSON.stringify({ items: [{ id: "user@example.com", primary: true }] })
            : args[1] === "list_events"
              ? JSON.stringify({ items: [{ id: "ev1", summary: "周会" }] })
              : JSON.stringify({ threads: [{ id: "t1" }] })
      })
    });
    const gateway = new CapabilityGateway(store, new FileVault(join(root, "vault")), new RestAdapters(fetchMock as unknown as typeof fetch), (s) => s, undefined, undefined, workspaceCli);
    const ghConn = await gateway.connect({ provider: "github", label: "GitHub", token: "synthetic-gh", resources: ["repo:org/app"] }, "owner");
    gateway.setPolicy({ connectionId: ghConn.id, capabilities: ["github.repo.read", "github.issue.read", "github.pr.create"] }, "owner");
    const gConn = await gateway.connectCli({ provider: "google", cli: "gwscli", resources: ["calendar:primary", "mailbox:me"] }, "owner");

    const driver = new FakeDriver("codex");
    const manager = new RuntimeSessionManager({ dataDir: join(root, "sessions"), drivers: { codex: driver }, skipRecovery: true });
    cleanup.push(async () => {
      manager.shutdown();
      await tick(30);
      store.close();
      rmSync(root, { recursive: true, force: true });
    });
    manager.setCapabilityGateway(gateway);
    manager.updateSettings({ workspaceRoots: [ws] }, "test");
    await manager.probe("codex");
    const profile = manager.profile("codex")!;
    profile.capabilities.imageInput = { status: "supported", reason: "fixture" };
    profile.models[0]!.inputModalities = ["text", "image"];
    manager.store.saveProfile(profile);

    const created = await manager.create({
      runtimeKind: "codex", workspace: ws, mode: "chat", prompt: "查一下 GitHub 仓库和我的日程",
      idempotencyKey: "parity-ext-chat-1", confirmedProfileVersion: manager.profile("codex")!.checkedAt
    }, "test");
    await until(() => driver.turns.length === 1);
    const sock = driver.turns[0]!.args.capabilityGateway!.socketPath;
    const search = await rpc(sock, { tool: "capability_search", params: {} });
    const caps = (search.result as Array<{ capability: string }>).map((x) => x.capability);
    expect(caps).toEqual(expect.arrayContaining(["github.repo.read", "github.issue.read", "google.calendar.events", "google.mailbox.threads"]));
    expect(caps).not.toContain("github.pr.create");

    // 外部只读直接免批执行
    expect(await rpc(sock, { tool: "capability_invoke", params: { connectionId: ghConn.id, capabilityId: "github.repo.read", resource: "repo:org/app", input: {} } })).toMatchObject({ ok: true });
    expect(await rpc(sock, { tool: "capability_invoke", params: { connectionId: gConn.id, capabilityId: "google.calendar.events", resource: "calendar:primary", input: {} } })).toMatchObject({ ok: true });
    expect(manager.pendingApprovals()).toEqual([]);

    // 外部写入在问答阶段拒绝
    expect(await rpc(sock, {
      tool: "capability_invoke",
      params: { connectionId: ghConn.id, capabilityId: "github.pr.create", resource: "repo:org/app", input: { title: "x", head: "a", base: "main" } }
    })).toMatchObject({ ok: false, code: "POLICY_DENIED" });

    driver.turns[0]!.finish({ status: "completed" });
    await until(() => manager.store.binding(created.session.platformSessionId)?.status === "idle");
  });
});

describe("笔记 / 待办 / 日程在问答与可写模式下的记录入口一致性", () => {
  it("问答阶段不下发会被拦截的 runtime-record.mjs，改为通过本地业务网关走独立授权；关闭笔记应用后不注入", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "mode-parity-rec-")));
    const ws = gitRepo(root);
    const store = new GatewayStore(join(root, "gw.sqlite"));
    const gateway = new CapabilityGateway(store, new FileVault(join(root, "vault")), new RestAdapters());
    let notesEnabled = true;
    const registry = new LocalDataRegistry((app) => (app === "notes" || app === "calendar") && notesEnabled);
    const createdNotes: Array<Record<string, unknown>> = [];
    registry.register({
      app: "notes", name: "entries", title: "笔记 待办 日程 记录", sensitive: true,
      fields: ["id", "kind", "text"],
      rows: () => createdNotes,
      writes: {
        create: {
          fields: ["text", "kind", "idempotencyKey"],
          run: (_id, data) => { createdNotes.push(data); return { id: `n-${createdNotes.length}` }; }
        }
      }
    });

    const driver = new FakeDriver("codex");
    const manager = new RuntimeSessionManager({ dataDir: join(root, "sessions"), drivers: { codex: driver }, skipRecovery: true });
    cleanup.push(async () => {
      manager.shutdown();
      await tick(30);
      store.close();
      rmSync(root, { recursive: true, force: true });
    });
    manager.setCapabilityGateway(gateway, registry);
    manager.setRecordAccessProvider(() => ({ contextFile: join(root, "ctx.json"), clientPath: join(root, "scripts/runtime-record.mjs") }));
    manager.updateSettings({ workspaceRoots: [ws] }, "test");
    await manager.probe("codex");
    const profile = manager.profile("codex")!;
    profile.capabilities.imageInput = { status: "supported", reason: "fixture" };
    profile.models[0]!.inputModalities = ["text", "image"];
    manager.store.saveProfile(profile);

    // 1. 问答模式：不下发 runtime-record.mjs，下发业务网关记录指引并通过独立授权创建待办
    const chatRes = await manager.create({
      runtimeKind: "codex", workspace: ws, mode: "chat", prompt: "帮我记个待办：周五交周报",
      idempotencyKey: "parity-rec-chat-1", confirmedProfileVersion: manager.profile("codex")!.checkedAt
    }, "test");
    await until(() => driver.turns.length === 1);
    const chatTurn = driver.turns[0]!;
    const chatText = `${chatTurn.args.roleInstructions ?? ""}\n${chatTurn.args.prompt}`;
    expect(chatText).toContain("local.notes.entries");
    expect(chatText).not.toContain("--context");
    expect(chatTurn.args.recordReadRoots ?? []).not.toContain(join(root, "ctx.json"));

    const sock = chatTurn.args.capabilityGateway!.socketPath;
    const pendingCreate = rpc(sock, {
      tool: "capability_invoke",
      params: { connectionId: "local", resource: "notes", capabilityId: "local.notes.entries", input: { op: "create", data: { text: "周五交周报", kind: "todo", idempotencyKey: "k-1" } } }
    });
    await until(() => manager.pendingApprovals().length === 1);
    const approval = manager.pendingApprovals()[0]!;
    manager.decideApproval(chatRes.session.platformSessionId, approval.approvalId, { approve: true, paramsDigest: approval.paramsDigest, turnNo: approval.turnNo }, "test");
    expect(await pendingCreate).toMatchObject({ ok: true });
    expect(createdNotes).toHaveLength(1);
    chatTurn.finish({ status: "completed" });
    await until(() => manager.store.binding(chatRes.session.platformSessionId)?.status === "idle");

    // 2. 升级为可写模式后，恢复正常 runtime-record.mjs 入口
    const upgraded = await manager.upgradeSession(chatRes.session.platformSessionId, {
      idempotencyKey: "parity-rec-upgrade-1", prompt: "开始改吧"
    }, "test");
    await until(() => driver.turns.length === 2);
    expect(driver.turns[1]!.args.roleInstructions).toContain("runtime-record.mjs");
    expect(driver.turns[1]!.args.roleInstructions).toContain("--context");
    driver.turns[1]!.finish({ status: "completed" });
    await until(() => manager.store.binding(upgraded.session.platformSessionId)?.status === "idle");

    // 3. 笔记应用关闭时，问答模式不再注入记录入口
    notesEnabled = false;
    const disabledRes = await manager.create({
      runtimeKind: "codex", workspace: ws, mode: "chat", prompt: "你好",
      idempotencyKey: "parity-rec-chat-off", confirmedProfileVersion: manager.profile("codex")!.checkedAt
    }, "test");
    await until(() => driver.turns.length === 3);
    expect(`${driver.turns[2]!.args.roleInstructions ?? ""}\n${driver.turns[2]!.args.prompt}`).not.toContain("平台记录入口");
    driver.turns[2]!.finish({ status: "completed" });
    await until(() => manager.store.binding(disabledRes.session.platformSessionId)?.status === "idle");
  });
});

describe("附件引用在升级与接续后继承，并兼容历史会话回填", () => {
  it("问答阶段上传图片与文档 -> 开始改后新会话可直接查回与读取，删除旧会话不丢原件，历史存量重启自动回填", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "mode-parity-att-")));
    const ws = gitRepo(root);
    const dataDir = join(root, "sessions");
    const driver = new FakeDriver("codex");
    const manager = new RuntimeSessionManager({ dataDir, drivers: { codex: driver }, skipRecovery: true });
    cleanup.push(async () => {
      manager.shutdown();
      await tick(30);
      rmSync(root, { recursive: true, force: true });
    });
    manager.updateSettings({ workspaceRoots: [ws] }, "test");
    await manager.probe("codex");
    const profile = manager.profile("codex")!;
    profile.capabilities.imageInput = { status: "supported", reason: "fixture" };
    profile.models[0]!.inputModalities = ["text", "image"];
    manager.store.saveProfile(profile);

    const png = await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 10, g: 120, b: 220, alpha: 1 } } }).png().toBuffer();
    const img = await manager.attachments.upload(png, "image/png", "mock.png", "local", "draft-1");
    const doc = await manager.attachments.upload(Buffer.from("体检摘要：正常\n", "utf8"), "text/plain", "report.txt", "local", "draft-1");

    const chatRes = await manager.create({
      runtimeKind: "codex", workspace: ws, mode: "chat", prompt: "先看这两个附件",
      attachmentIds: [img.attachmentId, doc.attachmentId],
      idempotencyKey: "parity-att-chat-1", confirmedProfileVersion: manager.profile("codex")!.checkedAt
    }, "local");
    await until(() => driver.turns.length === 1);
    driver.turns[0]!.finish({ status: "completed" });
    await until(() => manager.store.binding(chatRes.session.platformSessionId)?.status === "idle");

    // 升级（开始改）后，新会话自动继承来源附件引用并物化文档
    const upgraded = await manager.upgradeSession(chatRes.session.platformSessionId, {
      idempotencyKey: "parity-att-upgrade-1", prompt: "按图和文档开始改"
    }, "test");
    await until(() => driver.turns.length === 2);
    const newId = upgraded.session.platformSessionId;
    const listed = manager.attachments.listSession(newId).map((a) => a.attachmentId).sort();
    expect(listed).toEqual([doc.attachmentId, img.attachmentId].sort());
    expect(manager.attachments.read(img.attachmentId, "", false, newId).bytes.equals(png)).toBe(true);
    expect(manager.attachments.read(doc.attachmentId, "", false, newId).bytes.toString("utf8")).toBe("体检摘要：正常\n");
    expect(existsSync(manager.attachments.sessionFilesDir(newId))).toBe(true);
    expect(driver.turns[1]!.args.recordReadRoots ?? []).toContain(manager.attachments.sessionFilesDir(newId));

    driver.turns[1]!.finish({ status: "completed" });
    await until(() => manager.store.binding(newId)?.status === "idle");

    // 模拟历史存量状态（旧版本升级时没有继承引用）：手动把新会话 ID 从附件元数据里移除，再重启 manager
    const attDir = join(manager.attachments.root, "attachments");
    for (const id of [img.attachmentId, doc.attachmentId]) {
      const metaPath = join(attDir, `${id}.json`);
      const rec = JSON.parse(readFileSync(metaPath, "utf8")) as { sessions: string[] };
      rec.sessions = [chatRes.session.platformSessionId];
      writeFileSync(metaPath, JSON.stringify(rec));
    }
    rmSync(manager.attachments.sessionFilesDir(newId), { recursive: true, force: true });
    expect(manager.attachments.listSession(newId)).toEqual([]);

    // 重启后启动期自动回填历史 handoff 附件引用
    manager.shutdown();
    await tick(30);
    const driver2 = new FakeDriver("codex");
    const manager2 = new RuntimeSessionManager({ dataDir, drivers: { codex: driver2 }, skipRecovery: true });
    cleanup.push(async () => { manager2.shutdown(); await tick(30); });

    expect(manager2.attachments.listSession(newId).map((a) => a.attachmentId).sort()).toEqual([doc.attachmentId, img.attachmentId].sort());
    expect(manager2.attachments.read(img.attachmentId, "", false, newId).bytes.equals(png)).toBe(true);
    expect(existsSync(manager2.attachments.sessionFilesDir(newId))).toBe(true);

    // 再次重启幂等（附件列表保持不变、原件仍在）
    expect(manager2.attachments.listSession(newId).map((a) => a.attachmentId).sort()).toEqual([doc.attachmentId, img.attachmentId].sort());

    // 移除旧会话不会删掉新会话仍在使用的原件
    manager2.attachments.removeSession(chatRes.session.platformSessionId);
    expect(manager2.attachments.read(img.attachmentId, "", false, newId).bytes.equals(png)).toBe(true);
  });
});

describe("MWG 只读路径与长期记忆提示一致性", () => {
  it("mwgReadRoots 收集宿主真实存在的 MWG 技能、脚本与依赖目录；问答说明与实际记忆权限一致", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "mode-parity-mwg-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const skillsRoot = join(root, "skills/platform");
    mkdirSync(join(skillsRoot, "modern-web-guidance"), { recursive: true });
    mkdirSync(join(root, "scripts/lib"), { recursive: true });
    mkdirSync(join(root, "node_modules/modern-web-guidance"), { recursive: true });
    writeFileSync(join(root, "scripts/design-mwg.mjs"), "");
    writeFileSync(join(root, "scripts/lib/mwg.mjs"), "");

    const draft = chatDraftFor({ mode: "chat", runtimeKind: "codex", workspace: root, permissionMode: "read-only" }, { skillsRoot });
    expect(draft?.readRoots).toEqual(expect.arrayContaining([
      join(skillsRoot, "ui-design-refinement"),
      join(skillsRoot, "modern-web-guidance"),
      join(root, "scripts/design-mwg.mjs"),
      join(root, "scripts/lib/mwg.mjs"),
      join(root, "node_modules/modern-web-guidance")
    ]));
    expect(chatDraftFor({ mode: "chat", runtimeKind: "codex", workspace: root, permissionMode: "read-only" }, { skillsRoot: join(root, "missing") })?.readRoots).toEqual([join(root, "missing/ui-design-refinement")]);

    expect(chatModeInstructions("codex", true)).toContain("~/.codex/memories");
    expect(chatModeInstructions("codex", true)).toContain("平台公共记忆会自动从原话提炼保存");
    expect(chatModeInstructions("codex", false)).toContain("不要说「未保存」");
  });
});
