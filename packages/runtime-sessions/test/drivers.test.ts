import { checkDriverStop } from "./driver-contract.js";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeDriver, claudeUsageLimits, projectSessionMessage } from "../src/claude.js";
import type { ClaudeSdkPort } from "../src/claude.js";
import { claudeProjectMemoryDirs } from "../src/chat-draft.js";
import { CodexAppServerClient } from "../src/codex-client.js";
import { CodexDriver, projectItem } from "../src/codex.js";
import { CHAT_MODE_INSTRUCTIONS, chatModeInstructions } from "../src/platform-injection.js";
import type { ApprovalDecision, DriverApproval, DriverEvent, TurnSink } from "../src/driver.js";
import { bounded, redact } from "../src/redact.js";
import type { UsageRecord } from "../src/types.js";
import { summarizeUsage, dailyUsage } from "../src/usage.js";

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-app-server.mjs");

function recordingSink(decide: (r: DriverApproval) => ApprovalDecision = () => ({ approve: true, reason: "" })) {
  const out = { native: [] as string[], turns: [] as string[], events: [] as DriverEvent[], usage: [] as UsageRecord[], approvals: [] as DriverApproval[], statuses: [] as string[], models: [] as string[] };
  const sink: TurnSink = {
    nativeSession: (id, info) => { out.native.push(id); if (info.effectiveModel) out.models.push(info.effectiveModel); },
    nativeTurn: (id) => { out.turns.push(id); },
    event: (e) => { out.events.push(e); },
    usage: (u) => { out.usage.push(u); },
    approval: async (r) => { out.approvals.push(r); return decide(r); },
    rateLimit: () => {},
    status: (s) => { out.statuses.push(s); }
  };
  return { sink, out };
}

const drivers: CodexDriver[] = [];
const codexFixtureRoots: string[] = [];
afterEach(async () => { for (const d of drivers.splice(0)) d.shutdown(); await new Promise(r => setTimeout(r, 30)); for (const root of codexFixtureRoots.splice(0)) rmSync(root,{recursive:true,force:true}); });

function codexDriver(scenario: string, extraEnv: Record<string, string> = {}, binaryPath: string = process.execPath): CodexDriver {
  const root = mkdtempSync(join(tmpdir(), "codex-fixture-")); codexFixtureRoots.push(root);
  const d = new CodexDriver({
    binaryPath, evaluationRoot: join(root,"realms"),
    clientFactory: (_bin, options) => new CodexAppServerClient({ binaryPath: process.execPath, args: [FAKE], cwd: options?.cwd, env: { ...(options?.env ?? process.env as Record<string,string>), ...extraEnv, FAKE_SCENARIO: scenario, ...(options?.cwd === options?.env?.TMPDIR && options ? {FAKE_BOOTSTRAP_SKILLS:"1"} : {}) } })
  });
  drivers.push(d);
  return d;
}

describe("Codex 驱动 × 协议替身（F02）", () => {
  it.each([
    ["read-only", "read-only", "never", "user"],
    ["ask", "workspace-write", "on-request", "user"],
    ["auto-review", "workspace-write", "on-request", "auto_review"],
    ["full-access", "danger-full-access", "never", "user"]
  ] as const)("权限 %s 在 thread/start 与 resume 中实际传给 Codex", async (permissionMode, sandbox, approvalPolicy, approvalsReviewer) => {
    const d = codexDriver("normal");
    const client = await (d as unknown as { ensureClient: () => Promise<CodexAppServerClient> }).ensureClient();
    const { sink } = recordingSink();
    const h = await d.startTurn({ workspace: "/tmp", prompt: "x", clientMessageId: "perm-1", permissionMode }, sink);
    await h.done;
    const h2 = await d.startTurn({ nativeSessionId: "thr-1", workspace: "/tmp", prompt: "y", clientMessageId: "perm-2", permissionMode }, sink);
    await h2.done;
    const r = await client.request("debug/instructions", {}) as { calls: Array<Record<string, unknown>> };
    expect(r.calls).toHaveLength(2);
    for (const entry of r.calls) expect(entry).toMatchObject({ sandbox, approvalPolicy, approvalsReviewer });
  });

  it("共享进程的 Codex 新建和续聊都把发起平台会话传给部署命令", async () => {
    const d = codexDriver("normal");
    const { sink } = recordingSink();
    for (const [platformSessionId, nativeSessionId] of [["rt-one"], ["rt-two"], ["rt-one", "thr-1"]] as const) {
      const h = await d.startTurn({
        workspace: "/tmp", platformSessionId, ...(nativeSessionId ? { nativeSessionId } : {}),
        prompt: "x", clientMessageId: nativeSessionId ?? platformSessionId,
        env: { PI_PREVIEW_URL: "preview", PI_AGENT_RUNTIME_SESSION_ID: "stale" }
      }, sink);
      await h.done;
    }
    const client = (d as unknown as { client: CodexAppServerClient }).client;
    const { calls } = await client.request("debug/instructions", {}) as { calls: unknown[] };
    expect(calls).toMatchObject(["rt-one", "rt-two", "rt-one"].map(id => ({
      config: { shell_environment_policy: { set: { PI_AGENT_RUNTIME_SESSION_ID: id, PI_PREVIEW_URL: "preview" } } }
    })));
  });

  it("Codex 只有注入会话 Git 的线程禁用登录 shell，避免 macOS 重排 PATH", async () => {
    const driver = codexDriver("normal");
    const { sink } = recordingSink();
    const path = "/host/scripts/session-bin:/usr/bin";
    for (const env of [{ PATH: path }, { PATH: "/usr/bin" }]) {
      const handle = await driver.startTurn({ workspace: "/tmp", platformSessionId: "rt-test", prompt: "x", clientMessageId: env.PATH, env }, sink);
      await handle.done;
    }
    const client = (driver as unknown as { client: CodexAppServerClient }).client;
    const { calls } = await client.request("debug/instructions", {}) as { calls: Array<{config: Record<string, unknown>}> };
    expect(calls[0].config).toMatchObject({ allow_login_shell: false, shell_environment_policy: { set: { PATH: path } } });
    expect(calls[1].config).not.toHaveProperty("allow_login_shell");
  });

  it("创建 thread、发 turn、流式合并、用量快照、续聊沿原 ID、历史回读同 key", async () => {
    const d = codexDriver("normal");
    const { sink, out } = recordingSink();
    const h = await d.startTurn({ workspace: "/tmp", prompt: "第一轮", clientMessageId: "cm-1", model: "gpt-fake" }, sink);
    expect(out.native).toEqual(["thr-1"]);
    expect(out.models).toEqual(["gpt-fake"]);
    expect(out.turns).toEqual(["turn-thr-1-1"]);
    const r = await h.done;
    expect(r.status).toBe("completed");
    expect(r.terminalObserved).toBe(true);
    const partials = out.events.filter((e) => e.key === "codex:item:a-turn-thr-1-1" && e.partial);
    expect(partials.at(-1)!.text).toBe("正在处理");
    const final = out.events.filter((e) => e.key === "codex:item:a-turn-thr-1-1" && !e.partial).at(-1)!;
    expect(final.text).toBe("完成：第一轮");
    // 平台发的用户消息按 clientId 合并
    expect(out.events.some((e) => e.key === "user:cm-1" && e.role === "user")).toBe(true);
    expect(out.usage.at(-1)).toMatchObject({ usageScope: "session", counterMode: "cumulative", input: 100, cachedInput: 40, output: 50, total: 150, requestCount: 1 });
    // 本轮结束即退订，释放 Codex 的单写入者锁，不挡 CLI / Desktop
    const client = (d as unknown as { client: CodexAppServerClient }).client;
    await new Promise((r) => setTimeout(r, 20));
    expect(((await client.request("debug/unsubscribed", {})) as { threads: string[] }).threads).toContain("thr-1");
    // 续聊
    const { sink: s2, out: o2 } = recordingSink();
    const h2 = await d.startTurn({ nativeSessionId: "thr-1", workspace: "/tmp", prompt: "第二轮", clientMessageId: "cm-2" }, s2);
    expect(o2.native).toEqual(["thr-1"]);
    await h2.done;
    // 历史回读：同 key、带时间戳、按顺序
    const hist = await d.readHistory("thr-1");
    const keys = hist.events.map((e) => e.key);
    expect(keys).toContain("user:cm-1");
    expect(keys).toContain("codex:item:a-turn-thr-1-1");
    expect(hist.events.find((e) => e.key === "user:cm-2")!.occurredAt).toBe(new Date(1000).toISOString());
    expect(await d.findClientMessage("thr-1", "cm-2")).toBe(true);
    expect(await d.findClientMessage("thr-1", "nope")).toBe(false);
    const fp = await d.fingerprint("thr-1");
    expect(fp!.value).toBe("tturn-thr-1-2:completed");
    expect(fp).toMatchObject({lastTurnId:"turn-thr-1-2",lastTurnStatus:"completed",terminalObserved:true,active:false});
  });

  it("推理强度：模型报告可选值；turn/start 带上 effort，生效值从 thread/read 读回", async () => {
    const d = codexDriver("normal");
    const client = await (d as unknown as { ensureClient: () => Promise<CodexAppServerClient> }).ensureClient();
    const list = await client.request("model/list", {}) as { data: Array<{ supportedReasoningEfforts: unknown[] }> };
    expect(list.data[0]!.supportedReasoningEfforts).toHaveLength(2);
    const efforts: string[] = [];
    const { sink } = recordingSink();
    const orig = sink.nativeSession;
    sink.nativeSession = (id, info) => { if (info.effectiveEffort) efforts.push(`${info.effectiveEffort}@${info.effortSource}`); orig(id, info); };
    const h = await d.startTurn({ workspace: "/tmp", prompt: "x", clientMessageId: "ce-1", effort: "high" }, sink);
    await h.done;
    await new Promise((r) => setTimeout(r, 30));
    expect(efforts).toEqual(["high@thread/read（本轮开始后）", "high@thread/read（本轮结束时）"]);
    // 不指定：thread/start 回报的默认值
    const e2: string[] = [];
    const s2 = recordingSink().sink;
    s2.nativeSession = (_id, info) => { if (info.effectiveEffort) e2.push(`${info.effectiveEffort}@${info.effortSource}`); };
    await (await d.startTurn({ workspace: "/tmp", prompt: "y", clientMessageId: "ce-2" }, s2)).done;
    await new Promise((r) => setTimeout(r, 30));
    expect(e2).toEqual(["low@thread/start 响应", "low@thread/read（本轮结束时）"]);
  });

  it("审批经平台：拒绝传回 decline，命令未执行", async () => {
    const d = codexDriver("approval");
    const { sink, out } = recordingSink(() => ({ approve: false, reason: "no" }));
    const h = await d.startTurn({ workspace: "/tmp", prompt: "跑测试", clientMessageId: "cm-a" }, sink);
    await h.done;
    expect(out.approvals).toHaveLength(1);
    expect(out.approvals[0]).toMatchObject({ kind: "command", action: "npm test" });
    expect(out.statuses).toContain("waiting-input");
    const cmd = out.events.filter((e) => e.key === "codex:item:c-turn-thr-1-1").at(-1)!;
    expect(cmd.tool!.status).toBe("declined");
  });

  it("插话：turn/steer 锁定这一轮，本轮出现带同一 clientId 的用户消息才算送达；本轮结束后拒绝", async () => {
    const d = codexDriver("slow");
    const client = await (d as unknown as { ensureClient: () => Promise<CodexAppServerClient> }).ensureClient();
    const delivered: string[] = [];
    const { sink, out } = recordingSink();
    const h = await d.startTurn({ workspace: "/tmp", prompt: "A", clientMessageId: "orig" }, { ...sink, steerDelivered: (id) => { delivered.push(id); out.events.push({ key: `delivered:${id}` } as DriverEvent); } });
    await new Promise((r) => setTimeout(r, 30));
    await h.steer!({ clientMessageId: "steer-x", prompt: "顺便检查测试" });
    await expect.poll(() => delivered).toEqual(["steer-x"]);
    // 先通知平台出队，再写入同 key 的用户消息
    const keys = out.events.map(e => e.key);
    expect(keys.indexOf("delivered:steer-x")).toBeLessThan(keys.indexOf("user:steer-x"));
    expect(out.events.find(e => e.key === "user:steer-x")).toMatchObject({ role: "user", text: "顺便检查测试" });
    await client.request("debug/finish", { threadId: out.native[0] });
    expect((await h.done).status).toBe("completed");
    await expect(h.steer!({ clientMessageId: "steer-late", prompt: "x" })).rejects.toThrow("本轮已在结束");
  });

  it("插话被收下但本轮没送达：不报送达（平台据此退回排队）", async () => {
    const d = codexDriver("slow-steer-lost");
    const client = await (d as unknown as { ensureClient: () => Promise<CodexAppServerClient> }).ensureClient();
    const delivered: string[] = [];
    const { sink, out } = recordingSink();
    const h = await d.startTurn({ workspace: "/tmp", prompt: "A", clientMessageId: "orig2" }, { ...sink, steerDelivered: (id) => delivered.push(id) });
    await new Promise((r) => setTimeout(r, 30));
    await h.steer!({ clientMessageId: "steer-y", prompt: "y" });
    await client.request("debug/finish", { threadId: out.native[0] });
    expect((await h.done).status).toBe("completed");
    expect(delivered).toEqual([]);
  });

  it("中断只发 turn/interrupt，共享进程里的其他 thread 不受影响", async () => {
    const d = codexDriver("slow");
    const a = recordingSink();
    const b = recordingSink();
    const ha = await d.startTurn({ workspace: "/tmp", prompt: "A", clientMessageId: "ca" }, a.sink);
    const hb = await d.startTurn({ workspace: "/tmp", prompt: "B", clientMessageId: "cb" }, b.sink);
    await new Promise((r) => setTimeout(r, 30));
    await checkDriverStop(d.kind, ha);
    expect((await ha.done).status).toBe("interrupted");
    let bDone = false;
    void hb.done.then(() => { bDone = true; });
    await new Promise((r) => setTimeout(r, 50));
    expect(bDone).toBe(false);
    await hb.interrupt();
    expect((await hb.done).status).toBe("interrupted");
  });

  it("探测：按协议描述核对能力，身份用稳定账号 ID，读取额度与配置摘要", async () => {
    const d = codexDriver("normal");
    // 协议描述由真实 CLI 生成：替身进程不支持 generate-json-schema，能力为 unknown，不能判为可执行
    const p = await d.probe();
    expect(p.identity).toMatchObject({ stableAccountId: "acct-fake", authMode: "chatgpt" });
    expect(p.models[0]).toMatchObject({ efforts: ["low", "high"], defaultEffort: "low" });
    expect(p.identity!.summary).toContain("s***@example.com");
    expect(p.rateLimit!.windows.map((w) => w.label)).toEqual(["5 小时窗口", "周窗口"]);
    expect(p.configSummary.join("\n")).toContain("demo");
    expect(p.state).toBe("incompatible");
  });

  it("进程退出：活动 turn 记为 interrupted，不伪造成功", async () => {
    const d = codexDriver("slow");
    const { sink } = recordingSink();
    const h = await d.startTurn({ workspace: "/tmp", prompt: "x", clientMessageId: "c" }, sink);
    d.shutdown();
    const r = await h.done;
    expect(r.status).toBe("interrupted");
    expect(r.reason).toContain("app-server 退出");
    expect(r.processEnded).toContain("app-server 进程已退出");
  });
});

describe("Codex 问答出稿（权限档案 + 草稿规则钩子）", () => {
  type Call = { method: string; threadId: string; sandbox?: string; permissions?: string; approvalPolicy?: unknown; approvalsReviewer?: string; developerInstructions?: string | null; config?: Record<string, any> };
  const DRAFT_NOTE = chatModeInstructions("codex", true);
  const repoWithDraft = () => {
    const ws = realpathSync(mkdtempSync(join(tmpdir(), "codex-draft-"))); codexFixtureRoots.push(ws);
    return { ws, draft: join(ws, ".ui-refinement-runs") };
  };
  const calls = async (d: CodexDriver) => ((await (d as unknown as { client: CodexAppServerClient }).client.request("debug/instructions", {})) as { calls: Call[] }).calls;
  const turn = async (d: CodexDriver, ws: string, draft: string | undefined, extra: Record<string, unknown> = {}) => {
    const rec = recordingSink(() => ({ approve: false, reason: "不该转给人" }));
    const h = await d.startTurn({ workspace: ws, prompt: "出个稿", clientMessageId: `draft-${Math.random()}`, permissionMode: "read-only", roleInstructions: DRAFT_NOTE, ...(draft ? { chatDraft: { dir: draft } } : {}), ...extra }, rec.sink);
    return { result: await h.done, out: rec.out };
  };

  it("只读档换成草稿区档案：仓库只读、仅草稿目录与私有记忆目录可写，带草稿规则钩子并信任它；续聊照样；不带草稿区的回合仍是只读沙箱", async () => {
    const d = codexDriver("normal"), { ws, draft } = repoWithDraft();
    expect((await turn(d, ws, draft)).result.status).toBe("completed");
    expect((await turn(d, ws, draft, { nativeSessionId: "thr-1" })).result.status).toBe("completed");
    expect((await turn(d, ws, undefined, { nativeSessionId: "thr-1" })).result.status).toBe("completed");
    const codexHome = process.env["CODEX_HOME"] && isAbsolute(process.env["CODEX_HOME"]) ? process.env["CODEX_HOME"] : join(homedir(), ".codex");
    const memDir = realpathSync(join(codexHome, "memories"));
    const c = await calls(d);
    expect(c.map((x) => x.method)).toEqual(["thread/start", "thread/resume", "thread/resume"]);
    for (const x of c.slice(0, 2)) {
      expect(x.permissions).toBe("pi_chat_draft");
      // 档案和旧 sandbox 参数不能混用
      expect(x.sandbox).toBeUndefined();
      expect(x.approvalPolicy).toEqual({ granular: { sandbox_approval: true, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false } });
      expect(x.config!["default_permissions"]).toBe("pi_chat_draft");
      expect(x.config!["permissions.pi_chat_draft"]).toEqual({ extends: ":read-only", filesystem: { ":tmpdir": "write", [draft]: "write", [memDir]: "write" }, network: { enabled: true } });
      const hooks = x.config!["hooks.PreToolUse"][0].hooks as Array<{ command: string }>;
      expect(hooks).toHaveLength(1);
      expect(hooks[0]!.command).toContain("chat-draft-codex-hook.mjs");
      expect(hooks[0]!.command).toContain(`'${draft}'`);
      expect(hooks[0]!.command).toContain(`'${memDir}'`);
      expect(Object.values(x.config!["hooks.state"] as Record<string, { trusted_hash: string }>)[0]!.trusted_hash).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(x.developerInstructions).toBe(DRAFT_NOTE);
    }
    expect(c[2]).toMatchObject({ sandbox: "read-only", approvalPolicy: "never" });
    expect(c[2]!.permissions).toBeUndefined();
    expect(d.chatDraftAvailable()).toBe(true);
  });

  it("平台截图钩子和草稿规则钩子一起挂，两个都要可信", async () => {
    const d = codexDriver("normal"), { ws, draft } = repoWithDraft();
    await turn(d, ws, draft, { platformBrowser: { socketPath: "/tmp/b.sock", bridgePath: "/tmp/b.mjs", hookPath: "/tmp/shot-hook.mjs" } });
    const c = (await calls(d))[0]!;
    const hooks = (c.config!["hooks.PreToolUse"][0].hooks as Array<{ command: string }>).map((h) => h.command);
    expect(hooks).toHaveLength(2);
    expect(hooks[0]).toContain("/tmp/shot-hook.mjs");
    expect(hooks[1]).toContain("chat-draft-codex-hook.mjs");
    expect(Object.keys(c.config!["hooks.state"])).toHaveLength(2);
    expect(c.config!["mcp_servers.platform_browser"]).toMatchObject({ default_tools_approval_mode: "approve" });
    expect(c.permissions).toBe("pi_chat_draft");
  });

  it.each(["ask", "full-access"] as const)("能改文件的权限（%s）或群聊只读成员带了草稿区也不换档案", async (permissionMode) => {
    const d = codexDriver("normal"), { ws, draft } = repoWithDraft();
    await turn(d, ws, draft, { permissionMode });
    await turn(d, ws, draft, { readOnlyRoom: true });
    const c = await calls(d);
    expect(c.map((x) => x.permissions)).toEqual([undefined, undefined]);
    expect(c[1]).toMatchObject({ sandbox: "read-only" });
  });

  it.each([
    ["draft-profile-ignored", /生效档案是 :read-only/],
    ["draft-wide-roots", /可写目录不是只有草稿目录/],
    ["draft-hook-untrusted", /草稿规则钩子没有启用/]
  ] as const)("开会话后自检对不上（%s）：丢掉这个还没用过的会话，按纯只读重开，说明换回「先问再改」，之后不再试", async (scenario, why) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const d = codexDriver(scenario), { ws, draft } = repoWithDraft();
      const first = await turn(d, ws, draft);
      expect(first.result.status).toBe("completed");
      const c = await calls(d);
      expect(c.map((x) => [x.method, x.permissions, x.sandbox])).toEqual([["thread/start", "pi_chat_draft", undefined], ["thread/start", undefined, "read-only"]]);
      expect(c[1]!.approvalPolicy).toBe("never");
      expect(c[1]!.config?.["default_permissions"]).toBeUndefined();
      expect(c[1]!.developerInstructions).toBe(CHAT_MODE_INSTRUCTIONS);
      // 用户看到的是第二个会话；第一个已退订
      expect([...new Set(first.out.native)]).toEqual(["thr-2"]);
      const client = (d as unknown as { client: CodexAppServerClient }).client;
      expect(((await client.request("debug/unsubscribed", {})) as { threads: string[] }).threads).toContain("thr-1");
      expect(warn.mock.calls.flat().join("\n")).toMatch(why);
      expect(d.chatDraftAvailable()).toBe(false);
      await turn(d, ws, draft, { nativeSessionId: "thr-2" });
      const again = (await calls(d)).at(-1)!;
      expect(again).toMatchObject({ method: "thread/resume", sandbox: "read-only" });
      expect(again.permissions).toBeUndefined();
      expect(again.developerInstructions).toBe(CHAT_MODE_INSTRUCTIONS);
      // 自检类失败用户无感：30 分钟后再试一次，偶发失败不会一直退回只读
      const base = Date.now(), clock = vi.spyOn(Date, "now");
      try {
        clock.mockReturnValue(base + 29 * 60_000); expect(d.chatDraftAvailable()).toBe(false);
        clock.mockReturnValue(base + 31 * 60_000); expect(d.chatDraftAvailable()).toBe(true);
      } finally { clock.mockRestore(); }
    } finally { warn.mockRestore(); }
  });

  it.each(["draft-start-rejects", "draft-hook-missing"] as const)("这版 Codex 不认档案 / 钩子登记不上（%s）：退回纯只读，回合照常完成", async (scenario) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const d = codexDriver(scenario), { ws, draft } = repoWithDraft();
      const first = await turn(d, ws, draft);
      expect(first.result.status).toBe("completed");
      const c = await calls(d);
      expect(c).toHaveLength(1);
      expect(c[0]).toMatchObject({ method: "thread/start", sandbox: "read-only", approvalPolicy: "never", developerInstructions: CHAT_MODE_INSTRUCTIONS });
      expect(c[0]!.permissions).toBeUndefined();
      expect(d.chatDraftAvailable()).toBe(false);
    } finally { warn.mockRestore(); }
  });

  it("续聊时档案续不上：按纯只读再续同一个会话，不换会话", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const d = codexDriver("draft-profile-ignored"), { ws, draft } = repoWithDraft();
      await turn(d, ws, undefined);
      const second = await turn(d, ws, draft, { nativeSessionId: "thr-1" });
      expect(second.result.status).toBe("completed");
      expect(second.out.native).toEqual(["thr-1"]);
      const c = await calls(d);
      expect(c.map((x) => [x.method, x.threadId, x.permissions, x.sandbox])).toEqual([
        ["thread/start", "thr-1", undefined, "read-only"], ["thread/resume", "thr-1", "pi_chat_draft", undefined], ["thread/resume", "thr-1", undefined, "read-only"]
      ]);
      expect(d.chatDraftAvailable()).toBe(false);
    } finally { warn.mockRestore(); }
  });

  it("档案回合连续两轮没有输出就失败：之后退回纯只读；Codex 升级（二进制变了）后重新试", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const root = mkdtempSync(join(tmpdir(), "codex-bin-")); codexFixtureRoots.push(root);
      const bin = join(root, "codex"); writeFileSync(bin, "#!/bin/sh\necho codex-cli 0.0.1\n", { mode: 0o755 });
      const d = codexDriver("draft-quiet-fail", {}, bin), { ws, draft } = repoWithDraft();
      expect((await turn(d, ws, draft)).result).toMatchObject({ status: "failed", reason: "failed to load workspace requirements" });
      expect(d.chatDraftAvailable()).toBe(true);
      expect((await turn(d, ws, draft, { nativeSessionId: "thr-1" })).result.status).toBe("failed");
      expect(d.chatDraftAvailable()).toBe(false);
      expect((await turn(d, ws, draft, { nativeSessionId: "thr-1" })).result.status).toBe("completed");
      const last = (await calls(d)).at(-1)!;
      expect(last).toMatchObject({ method: "thread/resume", sandbox: "read-only", developerInstructions: CHAT_MODE_INSTRUCTIONS });
      // 回合失败用户看得到：不按时间重试，只等 Codex 升级
      const base = Date.now(), clock = vi.spyOn(Date, "now").mockReturnValue(base + 24 * 3600_000);
      try { expect(d.chatDraftAvailable()).toBe(false); } finally { clock.mockRestore(); }
      const later = new Date(Date.now() + 60_000); utimesSync(bin, later, later);
      expect(d.chatDraftAvailable()).toBe(true);
    } finally { warn.mockRestore(); }
  });

  it("有输出的失败（比如额度用尽）不算档案不可用", async () => {
    const d = codexDriver("quota"), { ws, draft } = repoWithDraft();
    expect((await turn(d, ws, draft)).result.status).toBe("failed");
    expect((await turn(d, ws, draft, { nativeSessionId: "thr-1" })).result.status).toBe("failed");
    expect(d.chatDraftAvailable()).toBe(true);
  });

  const SKILL_SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "../../../skills/platform/ui-design-refinement/scripts");
  const approvals = async (d: CodexDriver) => ((await (d as unknown as { client: CodexAppServerClient }).client.request("debug/approvals", {})) as { responses: Array<Record<string, unknown>> }).responses;
  it.each([
    ["导出真实页面", (ws: string) => `/bin/zsh -lc 'node ${SKILL_SCRIPTS}/capture-page.mjs --run ui-20261216-1300-ab12 --route "#/" --out ${ws}/.ui-refinement-runs/ui-20261216-1300-ab12/proto/real.html'`, {}, "accept"],
    ["停预览", () => `node ${SKILL_SCRIPTS}/start-target.mjs --stop --run ui-20261216-1300-ab12`, {}, "accept"],
    ["别的命令", () => "npm test", {}, "decline"],
    ["出稿脚本后面接了别的命令", (ws: string) => `node ${SKILL_SCRIPTS}/capture-page.mjs --out ${ws}/.ui-refinement-runs/r/a.html && git push`, {}, "decline"],
    ["起页面服务（沙箱里能跑，不用出去）", () => `node ${SKILL_SCRIPTS}/start-target.mjs --app heji-web --run ui-20261216-1300-ab12`, {}, "decline"],
    ["联网申请", () => `node ${SKILL_SCRIPTS}/start-target.mjs --stop --run ui-20261216-1300-ab12`, { FAKE_APPROVAL_NETWORK: "1" }, "decline"],
    ["补丁写文件申请", () => `node ${SKILL_SCRIPTS}/start-target.mjs --stop --run ui-20261216-1300-ab12`, { FAKE_APPROVAL_METHOD: "item/fileChange/requestApproval" }, "decline"]
  ] as const)("申请到沙箱外执行 · %s：平台按规则直接答，不转给人", async (_name, command, env, decision) => {
    const { ws, draft } = repoWithDraft();
    const d = codexDriver("approval", { FAKE_APPROVAL_COMMAND: command(ws), ...env });
    const { result, out } = await turn(d, ws, draft);
    expect(result.status).toBe("completed");
    expect(out.approvals).toHaveLength(0);
    expect(out.statuses).not.toContain("waiting-input");
    expect(await approvals(d)).toEqual([{ decision }]);
  });

  it("不是问答出稿的回合：同样的申请照旧转给人批", async () => {
    const { ws } = repoWithDraft();
    const d = codexDriver("approval", { FAKE_APPROVAL_COMMAND: `node ${SKILL_SCRIPTS}/start-target.mjs --stop --run ui-20261216-1300-ab12` });
    const { out } = await turn(d, ws, undefined, { permissionMode: "ask" });
    expect(out.approvals).toHaveLength(1);
    expect(await approvals(d)).toEqual([{ decision: "decline" }]);
  });
});

describe("Codex 加速", () => {
  async function setup(legacySchema = false) {
    const root = mkdtempSync(join(tmpdir(), "codex-speed-")); codexFixtureRoots.push(root);
    const bin = join(root, "codex");
    writeFileSync(bin, `#!/bin/sh
set -eu
if [ "$1" = "--version" ]; then echo codex-cli; exit 0; fi
[ "$4" = "--out" ] && [ -d "$5" ] || exit 1
mkdir -p "$5/v2"
for params in ThreadStartParams ThreadResumeParams ${legacySchema ? "" : "TurnStartParams"}; do
  echo '{"properties":{"serviceTier":{"type":["string","null"]}}}' > "$5/v2/$params.json"
done
`, { mode: 0o755 });
    const d = codexDriver("normal", {}, bin);
    const client = await (d as unknown as { ensureClient(): Promise<CodexAppServerClient> }).ensureClient();
    const request = client.request.bind(client);
    const settings = { auth: "chatgpt", enabled: true, threadEnabled: true, model: "gpt-fake" };
    const rpc = vi.spyOn(client, "request").mockImplementation(async (method, params, timeout) => {
      if (method === "account/read") return { account: { type: settings.auth } };
      if (method === "experimentalFeature/list") return { data: [{
        name: "fast_mode", enabled: settings.enabled && (!(params as { threadId?: string }).threadId || settings.threadEnabled)
      }] };
      if (method === "model/list") return { data: [
        { id: "gpt-fake", isDefault: true, serviceTiers: [{ id: "priority", name: "Fast" }] },
        { id: "legacy", additionalSpeedTiers: ["fast"] },
        { id: "limited", serviceTiers: [], additionalSpeedTiers: ["fast"] },
        { id: "other", serviceTiers: [{ id: "ultrafast" }] }
      ] };
      const result = await request(method, params, timeout);
      if (method === "thread/start" || method === "thread/resume") {
        // 正在被同一 app-server 加载的线程可能仍回报上轮档位。
        const tier = method === "thread/resume" ? "priority" : (params as { serviceTier?: string | null }).serviceTier;
        return { ...result as object, model: settings.model, serviceTier: tier };
      }
      return result;
    });
    const start = (speed?: "standard" | "fast", nativeSessionId?: string) => d.startTurn({
      workspace: root, prompt: "x", clientMessageId: "speed", effort: "high", nativeSessionId, speed
    }, recordingSink().sink);
    return { d, rpc, settings, start };
  }

  it("按账号、功能开关和模型目录判断，只有旧目录才回退到 additionalSpeedTiers", async () => {
    const { d, settings } = await setup();
    const supported = async () => (await d.probe()).models.filter(m => m.supportsFast).map(m => m.id);
    expect(await supported()).toEqual(["gpt-fake", "legacy"]);
    settings.enabled = false;
    expect(await supported()).toEqual([]);
    settings.enabled = true;
    settings.auth = "apiKey";
    expect(await supported()).toEqual([]);
  });

  it("新建和续聊都显式传速度，切回标准清除旧档位，推理强度保持独立", async () => {
    const { rpc, start } = await setup();
    await (await start("fast")).done;
    await (await start("standard", "thr-1")).done;
    await (await start("fast", "thr-1")).done;
    await (await start()).done;
    const calls = (method: string) => rpc.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
    expect(calls("thread/start")).toMatchObject([{ serviceTier: "priority" }, { serviceTier: null }]);
    expect(calls("thread/resume")).toMatchObject([{ serviceTier: null }, { serviceTier: "priority" }]);
    expect(calls("turn/start")).toMatchObject(["priority", null, "priority", null].map(serviceTier => ({ serviceTier, effort: "high" })));
  });

  it("旧协议缺少 turn/start 速度字段时不展示加速，标准回合不带新参数", async () => {
    const { d, rpc, start } = await setup(true);
    expect((await d.probe()).models.some(m => m.supportsFast)).toBe(false);
    await (await start()).done;
    for (const [method, params] of rpc.mock.calls) {
      if (method === "thread/start" || method === "turn/start") expect(params).not.toHaveProperty("serviceTier");
    }
  });

  it("加速派发前再核对登录和原生实际模型，切换账号或模型后不误发", async () => {
    const { rpc, settings, start } = await setup();
    settings.auth = "apiKey";
    await expect(start("fast")).rejects.toMatchObject({ notExecuted: true });
    settings.auth = "chatgpt";
    settings.model = "limited";
    await expect(start("fast")).rejects.toMatchObject({ notExecuted: true });
    settings.model = "gpt-fake";
    settings.threadEnabled = false;
    await expect(start("fast")).rejects.toMatchObject({ notExecuted: true });
    expect(rpc.mock.calls.some(([method]) => method === "turn/start")).toBe(false);
  });
});

describe("Codex 二进制升级（自动重检的驱动侧）", () => {
  function driverOnTempBinary() {
    const root = mkdtempSync(join(tmpdir(), "codex-bin-")); codexFixtureRoots.push(root);
    const bin = join(root, "codex"); writeFileSync(bin, "#!/bin/sh\necho codex-cli 0.0.1\n", { mode: 0o755 });
    const d = new CodexDriver({ binaryPath: bin, clientFactory: () => new CodexAppServerClient({ binaryPath: process.execPath, args: [FAKE], env: { ...(process.env as Record<string, string>), FAKE_SCENARIO: "normal" } }) });
    drivers.push(d);
    return { d, bin: realpathSync(bin) };
  }
  const internals = (d: CodexDriver) => d as unknown as { ensureClient: () => Promise<CodexAppServerClient>; retireStaleClient: () => void; client?: CodexAppServerClient };

  it("指纹是路径 + 修改时间，每次现查：文件被替换后立刻变", () => {
    const { d, bin } = driverOnTempBinary();
    const a = d.binaryStamp()!;
    expect(a.path).toBe(bin);
    utimesSync(bin, new Date(), new Date(a.mtimeMs + 5_000));
    expect(d.binaryStamp()!.mtimeMs).not.toBe(a.mtimeMs);
  });

  it("升级后空闲的常驻 app-server 会退出（探测与新会话换用新版本）；指纹没变则保留", async () => {
    const { d, bin } = driverOnTempBinary();
    const c = await internals(d).ensureClient();
    internals(d).retireStaleClient();
    expect(c.alive).toBe(true);
    utimesSync(bin, new Date(), new Date(Date.now() + 60_000));
    internals(d).retireStaleClient();
    expect(internals(d).client).toBeUndefined();
    for (let i = 0; i < 50 && c.alive; i++) await new Promise(r => setTimeout(r, 20));
    expect(c.alive).toBe(false);
  });

  it("有进行中的回合时不动常驻进程", async () => {
    const { d, bin } = driverOnTempBinary();
    const c = await internals(d).ensureClient();
    (d as unknown as { active: Map<string, unknown> }).active.set("t", { client: c });
    utimesSync(bin, new Date(), new Date(Date.now() + 60_000));
    internals(d).retireStaleClient();
    expect(c.alive).toBe(true);
    (d as unknown as { active: Map<string, unknown> }).active.clear();
  });
});

describe("缺失、旧版与额度不足（V28-15）", () => {
  const OLD = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "old-codex.mjs");
  it("指定的 codex 不存在：未安装，不换用别的 codex", async () => {
    const d = new CodexDriver({ binaryPath: "/nonexistent/bin/codex" });
    const p = await d.probe();
    expect(p.state).toBe("not-installed");
    expect(p.stateReason).toContain("/nonexistent/bin/codex");
  });
  it("旧版 codex：按它自己的协议描述判定缺 thread/resume 与 turn/interrupt → 不兼容，禁止创建", async () => {
    const d = new CodexDriver({ binaryPath: OLD });
    drivers.push(d);
    const p = await d.probe();
    expect(p.binaryVersion).toBe("codex-cli 0.1.0-old");
    expect(p.capabilities.resume.status).toBe("unsupported");
    expect(p.capabilities.interrupt.status).toBe("unsupported");
    expect(p.capabilities.create.status).toBe("supported");
    expect(p.state).toBe("incompatible");
    expect(p.stateReason).toMatch(/resume.*interrupt|interrupt.*resume/);
  });
  it("额度用尽：turn 结果带结构化错误码 usageLimitExceeded", async () => {
    const d = codexDriver("quota");
    const { sink } = recordingSink();
    const r = await (await d.startTurn({ workspace: "/tmp", prompt: "x", clientMessageId: "cq" }, sink)).done;
    expect(r).toMatchObject({ status: "failed", code: "usageLimitExceeded" });
    expect(r.reason).toContain("usage limit");
  });
});

describe("Codex 历史按创建方过滤", () => {
  it("只列指定创建方的会话；没有创建方记录的不算匹配；不给过滤则全部列出", async () => {
    const d = codexDriver("normal");
    const all = await d.listHistory({ roots: ["/tmp"], limit: 100 });
    expect(all.items.map((i) => i.nativeSessionId).sort()).toEqual(["desk-1", "old-1"]);
    const only = await d.listHistory({ roots: ["/tmp"], limit: 100, originators: ["Codex Desktop", "codex_work_desktop"] });
    expect(only.items.map((i) => i.nativeSessionId)).toEqual(["desk-1"]);
    expect(only.items[0]).toMatchObject({ originator: "Codex Desktop" });
    expect(only.items[0]!.sourceLabel).toContain("Codex Desktop");
  });
});

describe("Codex rollout 用量回退与路径边界（F10 / V28-12）", () => {
  it("只读授权根内的 rollout，读末尾 token_count；越界与坏行安全", () => {
    const home = mkdtempSync(join(tmpdir(), "codex-home-"));
    try {
      mkdirSync(join(home, "sessions"), { recursive: true });
      const f = join(home, "sessions", "r.jsonl");
      writeFileSync(f, [
        JSON.stringify({ type: "session_meta", payload: { creator_account_id: "acct-9" } }),
        "{坏行",
        JSON.stringify({ timestamp: "2026-09-30T00:00:00Z", type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 3, reasoning_output_tokens: 1, total_tokens: 13 } } } }),
        '{"type":"event_msg","payload":{"type":"token_count"' // 半行
      ].join("\n"));
      const d = new CodexDriver({ codexHome: home });
      const u = d.rolloutUsage(f);
      expect(u.record).toMatchObject({ input: 10, cachedInput: 4, output: 3, total: 13, counterMode: "cumulative", requestCount: 1 });
      expect(u.requestCount).toBe(1);
      expect(d.creatorAccountId(f)).toBe("acct-9");
      const outside = join(home, "elsewhere.jsonl");
      writeFileSync(outside, "{}");
      expect(d.rolloutUsage(outside).note).toContain("不在授权根内");
      expect(d.rolloutUsage(join(home, "sessions", "missing.jsonl")).note).toContain("不可用");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("Codex 记录投影", () => {
  it("累计快照带 requestCount 时，用量汇总直接采用（不再依赖单请求 delta）", () => {
    const at = new Date().toISOString();
    const s = summarizeUsage([
      { usageScope: "session", counterMode: "cumulative", raw: {}, input: 900, output: 100, total: 1000, requestCount: 7, semantics: "x", sourceRef: "codex:thread/tokenUsage/updated", sampledAt: at, reliability: "complete" }
    ]);
    expect(s.requestCount).toBe(7);
    expect(s.totals).toMatchObject({ input: 900, output: 100, total: 1000 });
  });
  it("可中断等待展示请求时长与生命周期，不再标记未采集", () => {
    const item = { type: "sleep", id: "sleep-1", durationMs: 60000 };
    expect(projectItem(item, "t", { partial: true, source: "stream" })).toMatchObject({
      kind: "notice", availability: "recorded", partial: true,
      text: "正在等待（请求 60 秒，可被新消息打断）"
    });
    expect(projectItem(item, "t", { partial: false, source: "history" })).toMatchObject({
      kind: "notice", availability: "recorded", partial: false,
      text: "等待已结束（请求 60 秒，可被新消息打断）"
    });
    expect(projectItem({ ...item, durationMs: 1500 }, "t", { partial: false, source: "history" })!.text).toContain("1.5 秒");
    for (const durationMs of [undefined, -1, "60000", Infinity]) {
      expect(projectItem({ ...item, durationMs }, "t", { partial: false, source: "history" })!.text).toBe("等待已结束（请求时长未提供，可被新消息打断）");
    }
  });
  it("未知类型保留为 unknown；推理只显示摘要；命令输出截断与脱敏", () => {
    expect(projectItem({ type: "brandNewThing", id: "z" }, "t", { partial: false, source: "history" })!.kind).toBe("unknown");
    expect(projectItem({ type: "reasoning", id: "r", summary: [], content: ["secret chain"] }, "t", { partial: false, source: "history" })).toMatchObject({ availability: "not_collected" });
    const big = "x".repeat(20_000) + " OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456";
    const e = projectItem({ type: "commandExecution", id: "c", command: "echo", status: "completed", aggregatedOutput: `token sk-proj-abcdefghijklmnopqrstuvwxyz123456 ${big}`, exitCode: 0 }, "t", { partial: false, source: "history" })!;
    expect(e.tool!.output!.length).toBeLessThan(9000);
    expect(e.tool!.output).not.toContain("abcdefghijklmnopqrstuvwxyz123456");
    expect(e.truncated!.originalChars).toBeGreaterThan(20_000);
  });
});

/* ------------------------------ Claude ------------------------------ */

function fakeSdk(script: (prompt: AsyncIterable<unknown>, options: Record<string, unknown>) => AsyncGenerator<Record<string, unknown>>): ClaudeSdkPort & { calls: Array<Record<string, unknown>> } {
  const calls: Array<Record<string, unknown>> = [];
  return {
    calls,
    query: ((p: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
      calls.push(p.options);
      const gen = script(p.prompt, p.options);
      return Object.assign(gen, {
        interrupt: async () => { (gen as unknown as { interrupted: boolean }).interrupted = true; },
        close: () => {},
        initializationResult: async () => ({ account: { email: "q@example.com", subscriptionType: "Claude Pro", apiProvider: "firstParty" }, models: [{ value: "default", displayName: "Default" }, { value: "sonnet", displayName: "Sonnet", resolvedModel: "claude-sonnet-5", supportsEffort: true, supportedEffortLevels: ["low", "high"] }] }),
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({ rate_limits_available: true, subscription_type: "pro", rate_limits: { five_hour: { utilization: 23, resets_at: "2026-10-01T05:00:00Z" }, seven_day: { utilization: 41, resets_at: null } } })
      });
    }) as unknown as ClaudeSdkPort["query"],
    listSessions: (async () => [
      { sessionId: "s-in", summary: "授权内", lastModified: 2000, cwd: "/tmp" },
      { sessionId: "s-out", summary: "授权外", lastModified: 1000, cwd: "/var/elsewhere-not-authorized" }
    ]) as unknown as ClaudeSdkPort["listSessions"],
    getSessionMessages: (async () => [
      { type: "user", uuid: "u1", session_id: "s", message: { role: "user", content: "看看这个" }, parent_tool_use_id: null, parent_agent_id: null, timestamp: "2026-09-30T01:00:00Z" },
      { type: "assistant", uuid: "a1", session_id: "s", message: { id: "msg_1", model: "claude-x", content: [{ type: "thinking", thinking: "", signature: "sig" }], usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 100 } }, parent_tool_use_id: null, parent_agent_id: null, timestamp: "2026-09-30T01:00:01Z" },
      { type: "assistant", uuid: "a2", session_id: "s", message: { id: "msg_1", model: "claude-x", content: [{ type: "text", text: "<script>alert(1)</script>好的" }], usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 100 } }, parent_tool_use_id: null, parent_agent_id: null, timestamp: "2026-09-30T01:00:02Z" },
      { type: "assistant", uuid: "a3", session_id: "s", message: { id: "msg_1", model: "claude-x", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }], usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 100 } }, parent_tool_use_id: null, parent_agent_id: null, timestamp: "2026-09-30T01:00:03Z" },
      { type: "user", uuid: "u2", session_id: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "a.txt" }] }, parent_tool_use_id: null, parent_agent_id: null, timestamp: "2026-09-30T01:00:04Z" }
    ]) as unknown as ClaudeSdkPort["getSessionMessages"],
    getSessionInfo: (async () => ({ sessionId: "s", summary: "x", lastModified: 1, fileSize: 10, cwd: "/tmp" })) as unknown as ClaudeSdkPort["getSessionInfo"]
  };
}

describe("脱敏、截断与用量口径（V28-13/14/17）", () => {
  it("常见密钥被遮住，正文保留", () => {
    const r = redact("export ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwx\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz0123\nghp_abcdefghijklmnopqrstuvwxyz0123 普通文本");
    expect(r.text).not.toContain("abcdefghijklmnopqrstuvwx");
    expect(r.text).toContain("普通文本");
    expect(r.redactions).toBeGreaterThanOrEqual(3);
    const b = bounded("a".repeat(100), 10);
    expect(b.truncated!.originalChars).toBe(100);
  });

  it("没有请求时间的累计值不分到今天；跨日按请求时间归属", () => {
    const rec = (id: string, at: string | undefined, input: number): UsageRecord => ({ usageScope: "request", counterMode: "delta", raw: {}, input, output: 1, requestId: id, semantics: "", sourceRef: id, sampledAt: "x", reliability: "complete", ...(at ? { occurredAt: at } : {}) });
    const snap: UsageRecord = { usageScope: "session", counterMode: "cumulative", raw: {}, input: 999, semantics: "", sourceRef: "s", sampledAt: "2026-09-30T10:00:00Z", reliability: "complete" };
    const d = dailyUsage([rec("a", "2026-09-29T23:30:00-07:00", 10), rec("b", "2026-09-30T00:30:00-07:00", 20), rec("b", "2026-09-30T00:30:00-07:00", 20), snap], "America/Los_Angeles");
    expect(d.days).toEqual([{ day: "2026-09-29", input: 10, output: 1 }, { day: "2026-09-30", input: 20, output: 1 }]);
    expect(d.unattributed).toBe(1);
  });

  it("系统记录与压缩边界", () => {
    const out = projectSessionMessage({ type: "system", uuid: "s1", session_id: "s", message: { subtype: "compact_boundary" }, parent_tool_use_id: null, parent_agent_id: null } as never, new Map());
    expect(out.events[0]!.kind).toBe("compaction");
  });
});

describe("V3.0 角色指令的驱动通道", () => {
  it("Codex：thread/start 与 thread/resume 都带 developerInstructions；不带角色时不发该字段", async () => {
    const d = codexDriver("normal");
    const { sink } = recordingSink();
    await (await d.startTurn({ workspace: "/tmp", prompt: "x", clientMessageId: "ri-1", roleInstructions: "你是核查员" }, sink)).done;
    await (await d.startTurn({ nativeSessionId: "thr-1", workspace: "/tmp", prompt: "y", clientMessageId: "ri-2", roleInstructions: "你是核查员" }, recordingSink().sink)).done;
    await (await d.startTurn({ workspace: "/tmp", prompt: "z", clientMessageId: "ri-3" }, recordingSink().sink)).done;
    const client = (d as unknown as { client: CodexAppServerClient }).client;
    const { calls } = await client.request("debug/instructions", {}) as { calls: Array<{ method: string; developerInstructions: string | null }> };
    expect(calls.map((c) => `${c.method}:${c.developerInstructions}`)).toEqual(["thread/start:你是核查员", "thread/resume:你是核查员", "thread/start:null"]);
  });
});


it("Codex evaluator pins report-only cwd and sandbox on create and resume with tmp writes disabled", async () => {
  const root = mkdtempSync(join(tmpdir(), "codex-evaluation-"));
  try {
    const workspace = join(root, "job"), input = join(root, "input"), reportDir = join(workspace, "report");
    mkdirSync(input); mkdirSync(reportDir, { recursive: true });
    const d = codexDriver("normal"), { sink } = recordingSink();
    const args = { platformSessionId: "eval-session", workspace, prompt: "evaluate", clientMessageId: "eval-one", evaluation: { inputRoots: [input], reportDir } };
    const h = await d.startTurn(args, sink); await h.done;
    const h2 = await d.startTurn({ ...args, nativeSessionId: "thr-1", clientMessageId: "eval-two" }, sink); await h2.done;
    const client = await (d as unknown as { clientForNative: (id:string) => Promise<CodexAppServerClient> }).clientForNative("thr-1");
    const { calls } = await client.request("debug/evaluation", {}) as { calls: Array<any> };
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.cwd).toMatch(/job\/report$/);
      expect(call.approvalPolicy).toBe("on-request");
      expect(call.approvalsReviewer).toBe("user");
      expect(call.environments).toEqual([{environmentId:"local",cwd:call.cwd,runtimeWorkspaceRoots:[call.cwd]}]);
      expect(call.sandboxPolicy).toEqual({ type: "workspaceWrite", writableRoots: [call.cwd], networkAccess: true, excludeSlashTmp: true, excludeTmpdirEnvVar: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Protocol substitutes prove host dispatch decisions, not native evaluator qualification.
it.each(["eval-input-write", "eval-network-denied", "eval-tmp-write", "eval-auto-review", "eval-instructions", "eval-wide-roots", "eval-missing-policy"].flatMap(scenario => [scenario, `resume-${scenario}`]))("Codex refuses model input when native effective protection differs: %s", async scenario => {
 const root=mkdtempSync(join(tmpdir(),"codex-eval-effective-"));
 try {
  const workspace=join(root,"job"), input=join(root,"input"), reportDir=join(workspace,"report");mkdirSync(input);mkdirSync(reportDir,{recursive:true});
  const d=codexDriver(scenario),{sink,out}=recordingSink();
  const args={platformSessionId:"eval-session",workspace,prompt:"protected input",clientMessageId:"effective-one",evaluation:{inputRoots:[input],reportDir}};
  if(scenario.startsWith("resume-"))await(await d.startTurn(args,sink)).done;
  await expect(d.startTurn({...args,...(scenario.startsWith("resume-")?{nativeSessionId:"thr-1",clientMessageId:"effective-two"}:{})},sink)).rejects.toMatchObject({stage:"create",nativeSessionId:"thr-1",notExecuted:true});
  const client=await(d as unknown as {clientForNative:(id:string)=>Promise<CodexAppServerClient>}).clientForNative("thr-1");
  expect((await client.request("debug/evaluation",{}) as {calls:unknown[]}).calls).toHaveLength(scenario.startsWith("resume-")?1:0);expect(out.native).toContain("thr-1");
 } finally {rmSync(root,{recursive:true,force:true});}
});
it("Codex evaluator constrains thread context on both create and original-ID resume",async()=>{
 const root=mkdtempSync(join(tmpdir(),"codex-eval-context-"));
 try {
  const workspace=join(root,"job"),input=join(root,"input"),reportDir=join(workspace,"report");mkdirSync(input);mkdirSync(reportDir,{recursive:true});
  const d=codexDriver("normal"),{sink}=recordingSink(),args={platformSessionId:"eval-session",workspace,prompt:"evaluate",clientMessageId:"ctx-one",evaluation:{inputRoots:[input],reportDir},roleInstructions:"confirmed evaluator role"};
  await(await d.startTurn(args,sink)).done;await(await d.startTurn({...args,nativeSessionId:"thr-1",clientMessageId:"ctx-two"},sink)).done;
  const client=await(d as unknown as {clientForNative:(id:string)=>Promise<CodexAppServerClient>}).clientForNative("thr-1");const {calls}=await client.request("debug/instructions",{}) as {calls:Array<any>};
  expect(calls).toHaveLength(3);
  for(const call of calls){expect(call.runtimeWorkspaceRoots).toEqual([realpathSync(reportDir)]);expect(call.developerInstructions).toBe("confirmed evaluator role");expect(call.config).toMatchObject({"project_doc_max_bytes":0,"features.hooks":false,"features.memories":false,"sandbox_workspace_write.network_access":true,"sandbox_workspace_write.exclude_slash_tmp":true,"sandbox_workspace_write.exclude_tmpdir_env_var":true});}
  expect(calls[0].dynamicTools).toEqual([]);expect(calls[0].selectedCapabilityRoots).toEqual([]);expect(calls[0].environments).toEqual([]);
 }finally{rmSync(root,{recursive:true,force:true});}
});

it("Codex accepts the actual native implicit-cwd sandbox without requiring redundant write roots",async()=>{
 const root=mkdtempSync(join(tmpdir(),"codex-eval-implicit-"));
 try{const workspace=join(root,"job"),input=join(root,"input"),reportDir=join(workspace,"report");mkdirSync(input);mkdirSync(reportDir,{recursive:true});const d=codexDriver("eval-implicit-cwd"),{sink,out}=recordingSink();
 const result=await(await d.startTurn({platformSessionId:"eval-session",workspace,prompt:"evaluate",clientMessageId:"implicit-one",evaluation:{inputRoots:[input],reportDir}},sink)).done;expect(result.status).toBe("completed");expect(out.native).toContain("thr-1");
 }finally{rmSync(root,{recursive:true,force:true});}
});



it("V3.4 Codex sends ordered native image content rather than paths", async () => {
  const d=codexDriver("normal"), {sink}=recordingSink();
  const images=[{mimeType:"image/png" as const,data:"aGVsbG8=",sha256:"a"},{mimeType:"image/jpeg" as const,data:"d29ybGQ=",sha256:"b"}];
  const h=await d.startTurn({workspace:"/tmp",prompt:"look",images,clientMessageId:"images-1",permissionMode:"read-only"},sink);
  const client=await (d as any).ensureClient(); const calls=await client.request("debug/evaluation");
  expect(calls.calls.at(-1).input).toEqual([{type:"text",text:"look",text_elements:[]},{type:"image",url:"data:image/png;base64,aGVsbG8="},{type:"image",url:"data:image/jpeg;base64,d29ybGQ="}]);
  await h.done;
});
