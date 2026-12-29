import { checkDriverStop } from "./driver-contract.js";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  QoderCnDriver,
  QODERCN_PARSER,
  encodeQoderProjectDir,
  parseQoderCnModels,
  parseQoderCnQuota,
  parseQoderCnQuotaRejection,
  parseQoderCnStatus,
  qoderCnQuotaReason,
  qodercnUsage,
  readQoderCnTranscript
} from "../src/qodercn.js";
import type { DriverApproval, DriverEvent, TurnSink } from "../src/driver.js";
import { defaultPermissionMode, permissionOptions, readOnlyPermissionMode } from "../src/permissions.js";

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

/** 构造一个本地假 qodercn CLI（支持 status -o json、--version 和 --acp JSON-RPC）。 */
function makeFakeQoderCn(dir: string, opts: { loggedIn?: boolean; needPermission?: boolean; browserPermission?: "platform_browser" | "other_mcp" } = {}): string {
  const loggedIn = opts.loggedIn ?? true;
  const needPermission = opts.needPermission ?? false;
  const browserPermission = opts.browserPermission ?? "";
  const bin = join(dir, "qodercn");
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const readline = require("node:readline");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("1.1.103"); process.exit(0); }
if (args[0] === "status") {
  console.log(JSON.stringify({
    logged_in: ${loggedIn ? "true" : "false"},
    version: "1.1.103",
    username: ${loggedIn ? '"tester"' : "null"},
    user_type: "personal_professional",
    login_method: "browser",
    auth_source: "local"
  }));
  process.exit(0);
}
if (args[0] === "--acp") {
  fs.writeFileSync(${JSON.stringify(join(dir, "acp-argv.json"))}, JSON.stringify(args));
  const rl = readline.createInterface({ input: process.stdin });
  const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
  let currentMode = "default";
  let currentModel = "auto";
  let pendingPrompt = null;
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "qoder-cli-cn", title: "Qoder CLI CN", version: "1.1.103" },
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { list: {}, resume: {}, fork: {}, close: {}, delete: {} },
            promptCapabilities: { image: true, embeddedContext: true },
            mcpCapabilities: { http: true, sse: true },
            _meta: { qoder: { promptQueueing: true } }
          }
        }
      });
    } else if (msg.method === "session/new" || msg.method === "session/resume") {
      const sid = msg.params?.sessionId || "sess-qoder-1";
      send({
        id: msg.id,
        result: {
          sessionId: sid,
          modes: {
            availableModes: [
              { id: "default", name: "Default" },
              { id: "acceptEdits", name: "Accept Edits" },
              { id: "auto", name: "Auto" },
              { id: "dontAsk", name: "Don't Ask" },
              { id: "yolo", name: "Bypass Permissions" }
            ],
            currentModeId: currentMode
          },
          models: {
            availableModels: [
              { modelId: "auto", name: "Auto (default)", description: "Reasoning · Vision · 0.30x Credit" },
              { modelId: "qmodel_latest", name: "Qwen4-Max", description: "Reasoning · Vision · New · 0.40x Credit" }
            ],
            currentModelId: currentModel
          }
        }
      });
    } else if (msg.method === "session/set_mode") {
      currentMode = msg.params.modeId;
      send({ id: msg.id, result: {} });
    } else if (msg.method === "session/set_model") {
      currentModel = msg.params.modelId;
      send({ id: msg.id, result: {} });
    } else if (msg.method === "session/prompt") {
      const sid = msg.params.sessionId;
      const text = (msg.params.prompt || []).map((p) => p.text || "").join("");
      if (text.includes("QUOTA_403")) {
        // 真实形态：Qoder 没用量时 RPC 直接报 403，响应体只有定价页
        send({ id: msg.id, error: { code: -32000, message: '[Error] inference.remoteChat.stream failed (403): {"pricingUrl":"https://qoder.com.cn/pricing?client=qoder"}' } });
        return;
      }
      if (text.includes("HOLD_FOR_CANCEL")) {
        pendingPrompt = { id: msg.id, sid };
        send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "working..." } } } });
        return;
      }
      send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "思考一下" } } } });
      if (${JSON.stringify(browserPermission)}) {
        const isPb = ${JSON.stringify(browserPermission)} === "platform_browser";
        const toolName = isPb ? "mcp__platform_browser__browser" : "mcp__other_mcp__run";
        pendingPrompt = { id: msg.id, sid, mode: currentMode, model: currentModel };
        // 前置 tool_call 带 _meta.qoder.toolName，随后的 request_permission 故意不带工具名，验证按 toolCallId 补全
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc-mcp-1",
              status: "pending",
              title: isPb ? "platform_browser" : "other_mcp",
              kind: "other",
              rawInput: { action: "open" },
              _meta: { qoder: { toolName } }
            }
          }
        });
        send({
          id: 901,
          method: "session/request_permission",
          params: {
            sessionId: sid,
            options: [
              { optionId: "proceed_always", name: "Allow for this session", kind: "allow_always" },
              { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
              { optionId: "cancel", name: "Reject", kind: "reject_once" }
            ],
            toolCall: {
              toolCallId: "tc-mcp-1",
              status: "pending",
              title: "MCP call",
              kind: "other",
              rawInput: { action: "open" }
            }
          }
        });
        return;
      }
      if (${needPermission ? "true" : "false"}) {
        pendingPrompt = { id: msg.id, sid, mode: currentMode, model: currentModel };
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc-1",
              status: "pending",
              title: "Write /tmp/a.txt",
              kind: "edit",
              rawInput: { file_path: "/tmp/a.txt", content: "hi" },
              _meta: { qoder: { toolName: "Write" } }
            }
          }
        });
        send({
          id: 901,
          method: "session/request_permission",
          params: {
            sessionId: sid,
            options: [
              { optionId: "proceed_always", name: "Allow for this session", kind: "allow_always" },
              { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
              { optionId: "cancel", name: "Reject", kind: "reject_once" }
            ],
            toolCall: {
              toolCallId: "tc-1",
              status: "pending",
              title: "Edit a.txt",
              kind: "edit",
              rawInput: { file_path: "/tmp/a.txt", content: "hi" },
              _meta: { qoder: { toolName: "Write" } }
            }
          }
        });
        return;
      }
      send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "回声:" + currentMode + ":" + currentModel + ":" + text } } } });
      send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "usage_update", used: 1200, size: 128000 } } });
      send({
        id: msg.id,
        result: {
          stopReason: "end_turn",
          usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150, cachedReadTokens: 20 }
        }
      });
    } else if (msg.id === 901 && pendingPrompt) {
      const outcome = msg.result?.outcome;
      const chosen = outcome?.outcome === "selected" ? outcome.optionId : "cancelled";
      const { id, sid } = pendingPrompt;
      pendingPrompt = null;
      send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "approval=" + chosen } } } });
      send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 } } });
    } else if (msg.method === "session/cancel" && pendingPrompt) {
      const { id } = pendingPrompt;
      pendingPrompt = null;
      send({ id, result: { stopReason: "cancelled" } });
    }
  });
}
`;
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return bin;
}

describe("QoderCN helpers and permissions", () => {
  it("uses auto as default permission mode and dontAsk for read-only compare", () => {
    expect(defaultPermissionMode("qodercn")).toBe("auto");
    expect(readOnlyPermissionMode("qodercn")).toBe("dontAsk");
    expect(permissionOptions("qodercn").map((o) => o.id)).toEqual([
      "default",
      "acceptEdits",
      "auto",
      "dontAsk",
      "bypassPermissions"
    ]);
  });

  it("parses status JSON and text fallback", () => {
    const parsed = parseQoderCnStatus(JSON.stringify({
      logged_in: true,
      version: "1.1.103",
      username: "kisenhust",
      user_type: "personal_professional",
      login_method: "browser",
      auth_source: "local"
    }));
    expect(parsed).toEqual({
      loggedIn: true,
      version: "1.1.103",
      username: "kisenhust",
      userType: "personal_professional",
      loginMethod: "browser",
      authSource: "local"
    });

    const textParsed = parseQoderCnStatus("Version: 1.1.103\nUsername: alice\nLogin Method: browser\n");
    expect(textParsed.loggedIn).toBe(true);
    expect(textParsed.username).toBe("alice");
  });

  it("parses ACP models and usage", () => {
    const models = parseQoderCnModels({
      models: {
        currentModelId: "auto",
        availableModels: [
          { modelId: "auto", name: "Auto (default)", description: "Reasoning · Vision · 0.30x Credit" },
          { modelId: "dmodel", name: "DeepSeek-V4-Pro", description: "Reasoning · Text Only" }
        ]
      }
    }, true);
    expect(models).toEqual([
      { id: "auto", label: "Auto", inputModalities: ["text", "image"], isDefault: true },
      { id: "dmodel", label: "DeepSeek-V4-Pro", inputModalities: ["text"] }
    ]);

    expect(qodercnUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }, {}, "r1", "auto", "2026-12-01T00:00:00Z")).toBeUndefined();
    const u = qodercnUsage({ inputTokens: 100, outputTokens: 25, totalTokens: 125 }, {}, "r2", "qmodel_latest", "2026-12-01T00:00:00Z");
    expect(u?.input).toBe(100);
    expect(u?.output).toBe(25);
    expect(u?.reliability).toBe("complete");
  });

  it("reads JSONL transcript for history, fingerprint and clientMessageId", () => {
    const dir = makeTmp("qodercn-hist-");
    const file = join(dir, "s1.jsonl");
    writeFileSync(file, [
      JSON.stringify({ type: "workspace-directories", sessionId: "s1", directories: ["/tmp/demo"] }),
      JSON.stringify({ type: "runtime-config", sessionId: "s1", model: "qmodel_latest" }),
      JSON.stringify({ type: "user", uuid: "u-1", promptId: "p-1", timestamp: "2026-12-02T00:00:01Z", message: { role: "user", content: [{ type: "text", text: "你好 QoderCN" }] } }),
      JSON.stringify({ type: "assistant", uuid: "a-1", timestamp: "2026-12-02T00:00:02Z", message: { role: "assistant", model: "qmodel_latest", stop_reason: "end_turn", content: [{ type: "thinking", thinking: "先打招呼" }, { type: "text", text: "你好！" }] } }),
      JSON.stringify({ type: "active-leaf", sessionId: "s1", leafUuid: "a-1" }),
      JSON.stringify({ type: "last-prompt", sessionId: "s1", lastPrompt: "你好 QoderCN" })
    ].join("\n") + "\n", "utf8");

    const parsed = readQoderCnTranscript(file, "s1")!;
    expect(parsed.workspace).toBe("/tmp/demo");
    expect(parsed.model).toBe("qmodel_latest");
    expect(parsed.title).toBe("你好 QoderCN");
    expect(parsed.terminalObserved).toBe(true);
    expect(parsed.clientMessageIds.has("u-1")).toBe(true);
    expect(parsed.fingerprint).toBe("q3:a-1");
    expect(parsed.events.map((e) => e.kind)).toEqual(["message", "reasoning", "message"]);
    expect(parsed.events[0]?.parserVersion).toBe(QODERCN_PARSER);
  });

  it("parses /usage PTY panel output (spaced and ANSI-compact) into quota windows", () => {
    const standard = [
      "QoderCN Plan          : Pro",
      "Plan Expires At       : Dec 5, 2026 at 00:00:00 GMT+8",
      "Plan Credits Used     : 1443/2000",
      "Add-on Credits Used   : 0/200",
      "Org Resource Package  : N/A"
    ].join("\n");
    const q1 = parseQoderCnQuota(standard, "2026-12-02T02:00:00.000Z");
    expect(q1.available).toBe(true);
    expect(q1.plan).toBe("Pro");
    expect(q1.windows).toEqual([
      { label: "加量", usedPercent: 0, resetsAt: null },
      { label: "套餐", usedPercent: 72.15, resetsAt: "2026-12-04T16:00:00.000Z" }
    ]);

    const dedicated = [
      "QoderCN Plan          : Pro",
      "Plan Expires At       : Jan 15, 2027 at 00:00:00 GMT+8",
      "Plan Credits Used     : 0/2000",
      "Add-on Credits Used   : 314/400",
      "Org Resource Package  : N/A",
      // 真实 PTY 光标移动会留下多个空格，段标题不保证单词间只有一个空格
      "Dedicated   Resource   Packages",
      "Qoder Bot Exclusive Credits   2 / 1000 credits",
      "Expires Dec 17, 2026",
      "Qwen Exclusive Credits   0 / 1000 credits",
      "Expires Jan 12, 2027"
    ].join("\n");
    const q3 = parseQoderCnQuota(dedicated, "2026-12-02T02:00:00.000Z");
    // Bot 专属积分没有对应模型：即使到期最早，也整行丢弃、不展示
    expect(q3.windows).toEqual([
      { label: "Qwen 专属", usedPercent: 0, resetsAt: "2027-01-12T08:00:00.000Z" },
      { label: "加量", usedPercent: 78.5, resetsAt: null },
      { label: "套餐", usedPercent: 0, resetsAt: "2027-01-14T16:00:00.000Z" }
    ]);

    const compactAnsi = "\x1b[32mQoderCNPlan:Pro\r\nPlanExpiresAt:Dec4,2026at08:00:00GMT-8\r\nPlanCreditsUsed:2000/2000\r\nAdd-onCreditsUsed:N/A\r\nOrgResourcePackage:N/A\x1b[0m";
    const q2 = parseQoderCnQuota(compactAnsi, "2026-12-02T02:00:00.000Z");
    expect(q2.plan).toBe("Pro");
    expect(q2.windows).toEqual([
      { label: "套餐", usedPercent: 100, resetsAt: "2026-12-04T16:00:00.000Z" }
    ]);

    expect(() => parseQoderCnQuota("Loading...")).toThrow(/Plan Credits Used/);
  });

  it("recognizes the QoderCN 403 pricingUrl rejection as running out of quota", () => {
    // 真实报错体：403 + 只有 pricingUrl，没有任何 quota / limit 字样
    const raw = '[Error] inference.remoteChat.stream failed (403): {"pricingUrl":"https://qoder.com.cn/pricing?client=qoder"}';
    expect(parseQoderCnQuotaRejection(raw)).toEqual({ pricingUrl: "https://qoder.com.cn/pricing?client=qoder" });
    expect(parseQoderCnQuotaRejection("HTTP 500 internal error")).toBeUndefined();
    expect(parseQoderCnQuotaRejection(undefined)).toBeUndefined();
    // 给人看的话要说清「没有用量了」和下一步是升级 / 充值，并带上充值页
    const reason = qoderCnQuotaReason("https://qoder.com.cn/pricing?client=qoder");
    expect(reason).toContain("没有可用用量");
    expect(reason).toContain("升级套餐或购买加量包");
    expect(reason).toContain("https://qoder.com.cn/pricing?client=qoder");
    expect(qoderCnQuotaReason()).not.toContain("undefined");
  });
});

describe("QoderCnDriver ACP lifecycle", () => {
  it("probes executable state with models, identity and honest unsupported capabilities", async () => {
    const dir = makeTmp("qodercn-probe-");
    const bin = makeFakeQoderCn(dir, { loggedIn: true });
    const driver = new QoderCnDriver({ binaryPath: bin, home: dir, stateDir: join(dir, "state") });
    try {
      const out = await driver.probe();
      expect(out.state).toBe("executable");
      expect(out.authVerified).toBe(true);
      expect(out.binaryVersion).toBe("1.1.103");
      expect(out.identity?.stableAccountId).toBe("qodercn:tester");
      expect(out.models.map((m) => m.id)).toEqual(["auto", "qmodel_latest"]);
      expect(out.capabilities.create.status).toBe("supported");
      expect(out.capabilities.approval.status).toBe("supported");
      expect(out.capabilities.rateLimits.status).toBe("supported");
      expect(out.capabilities.roleInstructions.status).toBe("unsupported");
    } finally {
      driver.shutdown();
    }
  });

  it("reads account quota through rateLimits()", async () => {
    const dir = makeTmp("qodercn-quota-");
    const bin = makeFakeQoderCn(dir, { loggedIn: true });
    const driver = new QoderCnDriver({
      binaryPath: bin,
      home: dir,
      stateDir: join(dir, "state"),
      quotaReader: async () => "QoderCN Plan : Pro\nPlan Expires At : Dec 5, 2026 at 00:00:00 GMT+8\nPlan Credits Used : 1443/2000\nAdd-on Credits Used : 50/200\nOrg Resource Package : N/A\n"
    });
    try {
      const rl = await driver.rateLimits();
      expect(rl?.available).toBe(true);
      expect(rl?.plan).toBe("Pro");
      expect(rl?.windows).toEqual([
        { label: "加量", usedPercent: 25, resetsAt: null },
        { label: "套餐", usedPercent: 72.15, resetsAt: "2026-12-04T16:00:00.000Z" }
      ]);
    } finally {
      driver.shutdown();
    }
  });

  it("reports needs-login with terminal instructions when not logged in", async () => {
    const dir = makeTmp("qodercn-unauth-");
    const bin = makeFakeQoderCn(dir, { loggedIn: false });
    const driver = new QoderCnDriver({ binaryPath: bin, home: dir, stateDir: join(dir, "state") });
    try {
      const out = await driver.probe();
      expect(out.state).toBe("needs-login");
      expect(out.stateReason).toContain("qodercn login");
    } finally {
      driver.shutdown();
    }
  });

  it("runs a turn with mode/model selection, streaming, usage, approval and cancel", async () => {
    const dir = makeTmp("qodercn-turn-");
    const bin = makeFakeQoderCn(dir, { loggedIn: true, needPermission: false });
    const driver = new QoderCnDriver({ binaryPath: bin, home: dir, stateDir: join(dir, "state") });
    const events: DriverEvent[] = [];
    const usages: unknown[] = [];
    const sink: TurnSink = {
      nativeSession: () => {},
      nativeTurn: () => {},
      event: (e) => events.push(e),
      usage: (u) => usages.push(u),
      approval: async () => ({ approve: true, reason: "ok" }),
      rateLimit: () => {},
      status: () => {}
    };
    try {
      const handle = await driver.startTurn({
        workspace: dir,
        prompt: "hello",
        model: "qmodel_latest",
        permissionMode: "bypassPermissions",
        clientMessageId: "11111111-1111-4111-8111-111111111111"
      }, sink);
      const res = await handle.done;
      expect(res.status).toBe("completed");
      expect(events.some((e) => e.kind === "message" && !e.partial && e.text?.includes("yolo:qmodel_latest:hello"))).toBe(true);
      expect(usages.length).toBe(1);

      // 中断测试
      const cancelHandle = await driver.startTurn({
        nativeSessionId: "sess-qoder-1",
        workspace: dir,
        prompt: "HOLD_FOR_CANCEL",
        clientMessageId: "22222222-2222-4222-8222-222222222222"
      }, sink);
      const cancelRes = await checkDriverStop(driver.kind, cancelHandle);
      expect(cancelRes.status).toBe("cancelled");
    } finally {
      driver.shutdown();
    }
  });

  it("reports «running out of quota» as a quota failure with the upgrade link", async () => {
    const dir = makeTmp("qodercn-quota-403-");
    const bin = makeFakeQoderCn(dir, { loggedIn: true });
    const driver = new QoderCnDriver({ binaryPath: bin, home: dir, stateDir: join(dir, "state") });
    const sink: TurnSink = {
      nativeSession: () => {},
      nativeTurn: () => {},
      event: () => {},
      usage: () => {},
      approval: async () => ({ approve: true, reason: "ok" }),
      rateLimit: () => {},
      status: () => {}
    };
    try {
      const handle = await driver.startTurn({ workspace: dir, prompt: "QUOTA_403", clientMessageId: "33333333-3333-4333-8333-333333333333" }, sink);
      const res = await handle.done;
      // 平台据此记「被中断」（QUOTA_CODES 里的 usageLimitExceeded），不排自动续聊
      expect(res.status).toBe("failed");
      expect(res.code).toBe("usageLimitExceeded");
      expect(res.reason).toContain("没有可用用量");
      expect(res.reason).toContain("升级套餐或购买加量包");
      expect(res.reason).toContain("https://qoder.com.cn/pricing?client=qoder");
      // 不再把 403 的原始 JSON 当报错正文
      expect(res.reason).not.toContain("pricingUrl");
      expect(res.terminalObserved).toBe(true);
    } finally {
      driver.shutdown();
    }
  });

  it.each([
    [{ approve: true, scope: "session", reason: "allowed" }, "proceed_always"],
    [{ approve: true, reason: "once" }, "proceed_once"],
    [{ approve: false, reason: "denied" }, "cancel"]
  ] as const)("bridges session/request_permission to platform approval sink: %j", async (decision, expected) => {
    const dir = makeTmp("qodercn-perm-");
    const bin = makeFakeQoderCn(dir, { loggedIn: true, needPermission: true });
    const driver = new QoderCnDriver({ binaryPath: bin, home: dir, stateDir: join(dir, "state") });
    const approvals: DriverApproval[] = [];
    const events: DriverEvent[] = [];
    const sink: TurnSink = {
      nativeSession: () => {},
      nativeTurn: () => {},
      event: (e) => events.push(e),
      usage: () => {},
      approval: async (req) => { approvals.push(req); return decision; },
      rateLimit: () => {},
      status: () => {}
    };
    try {
      const handle = await driver.startTurn({
        workspace: dir,
        prompt: "write file",
        permissionMode: "default",
        clientMessageId: "33333333-3333-4333-8333-333333333333"
      }, sink);
      const res = await handle.done;
      expect(res.status).toBe("completed");
      expect(approvals.length).toBe(1);
      expect(approvals[0]?.kind).toBe("file-change");
      expect(events.some((e) => e.kind === "message" && !e.partial && e.text === "approval=" + expected)).toBe(true);
    } finally {
      driver.shutdown();
    }
  });

  it("lists and reads local JSONL history under authorized roots", async () => {
    const dir = makeTmp("qodercn-list-");
    const ws = join(dir, "work");
    const projDir = join(dir, ".qoder-cn", "projects", encodeQoderProjectDir(ws));
    mkdirSync(projDir, { recursive: true });
    writeFileSync(join(projDir, "hist-1.jsonl"), [
      JSON.stringify({ type: "workspace-directories", sessionId: "hist-1", directories: [ws] }),
      JSON.stringify({ type: "user", uuid: "u-hist-1", timestamp: "2026-12-02T01:00:00Z", message: { role: "user", content: [{ type: "text", text: "列出目录" }] } }),
      JSON.stringify({ type: "assistant", uuid: "a-hist-1", timestamp: "2026-12-02T01:00:02Z", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "完成" }] } })
    ].join("\n") + "\n", "utf8");

    const driver = new QoderCnDriver({ home: dir, stateDir: join(dir, "state") });
    const list = await driver.listHistory({ roots: [ws], limit: 10 });
    expect(list.items.length).toBe(1);
    expect(list.items[0]?.nativeSessionId).toBe("hist-1");
    expect(list.items[0]?.sourceLabel).toBe("QoderCN");
    const read = await driver.readHistory("hist-1", { workspace: ws });
    expect(read.events.length).toBe(2);
    expect(await driver.findClientMessage("hist-1", "u-hist-1", { workspace: ws })).toBe(true);
    expect((await driver.fingerprint("hist-1", { workspace: ws }))?.value).toBe("q2:a-hist-1");
  });

  it("fetches rateLimit during probe and falls back cleanly if quota reader fails", async () => {
    const dir = makeTmp("qodercn-probe-rl-");
    const bin = makeFakeQoderCn(dir, { loggedIn: true });
    const withQuota = new QoderCnDriver({
      binaryPath: bin,
      home: dir,
      stateDir: join(dir, "state-ok"),
      quotaReader: async () => [
        "QoderCN Plan: Pro",
        "Plan Expires At: Dec 4, 2026 at 08:00:00 GMT-8",
        "Plan Credits Used: 1443/2000",
        "Add-on Credits Used: 20/200"
      ].join("\n")
    });
    const withoutQuota = new QoderCnDriver({
      binaryPath: bin,
      home: dir,
      stateDir: join(dir, "state-err"),
      quotaReader: async () => { throw new Error("pty unavailable"); }
    });
    try {
      const ok = await withQuota.probe();
      expect(ok.state).toBe("executable");
      expect(ok.capabilities.rateLimits.status).toBe("supported");
      expect(ok.rateLimit?.plan).toBe("Pro");
      expect(ok.rateLimit?.windows).toEqual([
        { label: "加量", usedPercent: 10, resetsAt: null },
        { label: "套餐", usedPercent: 72.15, resetsAt: "2026-12-04T16:00:00.000Z" }
      ]);

      const fallback = await withoutQuota.probe();
      expect(fallback.state).toBe("executable");
      expect(fallback.capabilities.rateLimits.status).toBe("supported");
      expect(fallback.rateLimit).toBeUndefined();
    } finally {
      withQuota.shutdown();
      withoutQuota.shutdown();
    }
  });

  it("auto-allows platform_browser permission when mounted, while keeping other MCP / unmounted / readOnlyRoom guarded", async () => {
    const browser = { socketPath: "/tmp/q-pb.sock", bridgePath: "/tmp/q-pb.mjs", hookPath: "/tmp/q-hook.mjs" };
    const runCase = async (browserPermission: "platform_browser" | "other_mcp", extra: { platformBrowser?: typeof browser; readOnlyRoom?: boolean }) => {
      const dir = makeTmp("qodercn-pb-");
      const bin = makeFakeQoderCn(dir, { loggedIn: true, browserPermission });
      const driver = new QoderCnDriver({ binaryPath: bin, home: dir, stateDir: join(dir, "state") });
      const approvals: DriverApproval[] = [];
      const events: DriverEvent[] = [];
      const sink: TurnSink = {
        nativeSession: () => {},
        nativeTurn: () => {},
        event: (e) => events.push(e),
        usage: () => {},
        approval: async (req) => { approvals.push(req); return { approve: false, reason: "denied" }; },
        rateLimit: () => {},
        status: () => {}
      };
      try {
        const h = await driver.startTurn({
          workspace: dir,
          prompt: "open page",
          permissionMode: extra.readOnlyRoom ? "dontAsk" : "default",
          clientMessageId: "44444444-4444-4444-8444-444444444444",
          ...extra
        }, sink);
        expect((await h.done).status).toBe("completed");
        const argv = JSON.parse(readFileSync(join(dir, "acp-argv.json"), "utf8")) as string[];
        const msg = events.find((e) => e.kind === "message" && !e.partial)?.text;
        return { approvals, argv, msg };
      } finally {
        driver.shutdown();
      }
    };

    const mounted = await runCase("platform_browser", { platformBrowser: browser });
    expect(mounted.argv).toEqual(["--acp", "--allowed-tools", "mcp__platform_browser__browser", "--allowed-tools", "mcp__platform_browser__platform_ui",
        "--allowed-tools", "mcp__capability_gateway__capability_search", "--allowed-tools", "mcp__capability_gateway__capability_describe", "--allowed-tools", "mcp__capability_gateway__capability_invoke"]);
    expect(mounted.approvals).toHaveLength(0);
    expect(mounted.msg).toBe("approval=proceed_always");

    const unmounted = await runCase("platform_browser", {});
    expect(unmounted.approvals).toHaveLength(1);
    expect(unmounted.msg).toBe("approval=cancel");

    const ro = await runCase("platform_browser", { platformBrowser: browser, readOnlyRoom: true });
    expect(ro.approvals).toHaveLength(1);
    expect(ro.msg).toBe("approval=cancel");

    const other = await runCase("other_mcp", { platformBrowser: browser });
    expect(other.approvals).toHaveLength(1);
    expect(other.msg).toBe("approval=cancel");
  });
});
