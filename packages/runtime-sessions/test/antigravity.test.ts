import { checkDriverStop } from "./driver-contract.js";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as agyMod from "../src/antigravity.js";
import { AntigravityDriver, antigravityQuotaNotice, antigravityUsage, parseAntigravityQuota, parseModels, readStepsFingerprint, stepsFingerprint, toolEvent } from "../src/antigravity.js";
import { CHAT_DRAFT_RUNTIMES, chatDraftFor } from "../src/chat-draft.js";
import { capabilityPointerPath } from "../src/mcp-access.js";
import { COMPARE_WORKTREE_PERMISSION_MODES, defaultPermissionMode, effectivePermissionMode, permissionOptions } from "../src/permissions.js";
import { screenshotReportProblems, startPlatformBrowser, verifyScreenshotReceipt } from "../src/platform-browser.js";

/** 一个说 ACP 的假 agy：行为由同目录的 mode 文件控制（驱动只给子进程传白名单环境变量），不依赖真实账号。 */
const FAKE_AGY = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv[2] === "--version") { console.log("9.9.9"); process.exit(0); }
const mode = (() => { try { return require("node:fs").readFileSync(__dirname + "/mode", "utf8").trim(); } catch { return ""; } })();
if (process.argv[2] === "-p") {
  require("node:fs").writeFileSync(__dirname + "/quota-call.json", JSON.stringify({args:process.argv.slice(2),home:process.env.HOME,cwd:process.cwd()}));
  if(mode === "quota-timeout") { setInterval(()=>{},1000); return; }
  if(mode === "quota-invalid-json") { console.log("not JSON"); process.exit(0); }
  if(mode === "quota-command-failure") { console.error("private stderr must not reach the page"); process.exit(1); }
  console.log(JSON.stringify({status:"SUCCESS",num_turns:0,command:{name:"usage",data:{groups:[
    {name:"Gemini Models",buckets:[{window:"weekly",remaining_fraction:0.9976076483726501,reset_time:"2026-11-28T17:49:54Z"},{window:"5h",remaining_fraction:0.75,reset_time:"2026-11-22T06:42:20Z"}]},
    {name:"Claude and GPT models",buckets:[{window:"weekly",remaining_fraction:0,reset_time:null},{window:"5h",remaining_fraction:1,reset_time:"2026-11-22T06:57:49Z"}]},
    {name:"Gemini 4 Argon",buckets:[{window:"weekly",remaining_fraction:0.5,reset_time:"2026-11-29T01:57:49Z"}]}
  ]}}})); process.exit(0);
}
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const created = new Set();
const bypassFlag = process.argv.includes("--dangerously-skip-permissions");
let nextServerId = 1000, pendingPrompt, cancelled = false;
const models = { availableModels: ["gemini-4-neon-high","gemini-4-neon-low","gemini-4-neon-medium","gpt-oss-120b-medium"].map((modelId) => ({ modelId, name: modelId })) };
const tier = () => { try { return JSON.parse(require("node:fs").readFileSync(__dirname + "/tier", "utf8")); } catch { return { name: "Google AI Pro", id: "g1-pro-tier" }; } };
const sessionResult = (sessionId) => ({ sessionId, models,
  modes: { currentModeId: "default", availableModes: [] },
  configOptions: [
    { id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }, { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" }] },
    { id: "thought_level", currentValue: "high", options: [] }
  ], _meta: { antigravity: { tier: tier() } } });
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (mode === "record-process" && ["session/new","session/resume","session/set_mode","session/prompt"].includes(m.method)) {
    require("node:fs").appendFileSync(__dirname + "/process-requests", JSON.stringify({ pid: process.pid, cwd: process.cwd(), argv: process.argv.slice(2), bypass: bypassFlag, method: m.method, params: m.params }) + "\\n");
  }
  if (m.method === "initialize") {
    if (mode.startsWith("elicit")) require("node:fs").writeFileSync(__dirname + "/initialize.json", JSON.stringify(m.params));
    return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } }, agentInfo: { name: "Fake ACP", version: "1" } } });
  }
  if (mode === "record-mcp" && ["session/new","session/resume"].includes(m.method)) {
    require("node:fs").appendFileSync(__dirname + "/mcp-requests", JSON.stringify({method:m.method, params:m.params}) + "\\n");
  }
  if (["session/new","session/resume"].includes(m.method) && m.params && Array.isArray(m.params.mcpServers) && m.params.mcpServers[0]) {
    globalThis.lastMcpServer = m.params.mcpServers[0];
  }
  if (m.method === "session/new") {
    if (mode === "needs-login") return send({ id: m.id, error: { code: -32000, message: "authentication required: please login" } });
    const id = "sess-" + created.size; created.add(id); return send({ id: m.id, result: sessionResult(id) });
  }
  if (m.method === "session/resume") { created.add(m.params.sessionId); return send({ id: m.id, result: sessionResult(m.params.sessionId) }); }
  if (m.method === "session/set_mode" || m.method === "session/set_config_option") return send({ id: m.id, result: {} });
  if (m.method === "session/cancel") { cancelled = true; if (pendingPrompt) send({ id: pendingPrompt, result: { stopReason: "cancelled", usage: { inputTokens: 5, outputTokens: 1 } } }); return; }
  if (m.method === "session/prompt") {
    const sid = m.params.sessionId;
    if (mode === "chat-draft-recover") {
      globalThis.recoverAttempt = (globalThis.recoverAttempt || 0) + 1;
      const attempt = globalThis.recoverAttempt;
      require("node:fs").appendFileSync(__dirname + "/recovery-prompts.jsonl", JSON.stringify({ attempt, messageId: m.params.messageId || null, text: (m.params.prompt || []).map(p => p.text || "").join("\\n") }) + "\\n");
      const maxDeny = (() => { try { return Number(require("node:fs").readFileSync(__dirname + "/recover-max-deny", "utf8").trim()) || 1; } catch { return 1; } })();
      if (attempt <= maxDeny) {
        const permId = nextServerId++;
        const toolCallId = "denied-" + attempt;
        const cmd = attempt === 1 ? "node -e 'console.log(1)'" : "rm -rf apps";
        update(sid, { sessionUpdate: "tool_call", toolCallId, name: "run_command", kind: "execute", status: "in_progress", rawInput: { CommandLine: cmd } });
        send({ id: permId, method: "session/request_permission", params: { sessionId: sid, toolCall: { toolCallId, name: "run_command", kind: "execute", rawInput: { CommandLine: cmd } }, options: [
          { optionId: "allow-once", name: "Allow Once", kind: "allow_once" },
          { optionId: "deny-once", name: "Deny Once", kind: "reject_once" }
        ] } });
        readline.createInterface({ input: process.stdin }).on("line", (l2) => {
          const r = JSON.parse(l2);
          if (r.id !== permId) return;
          update(sid, { sessionUpdate: "tool_call_update", toolCallId, status: "failed", rawOutput: { output: "user denied permission" } });
          send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 100 * attempt, outputTokens: 5 } } });
        });
        return;
      }
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "已改用只读工具查明原因并完成答复" } });
      send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 120, outputTokens: 20 } } });
      return;
    }
    if (["chat-draft", "chat-draft-bg", "chat-draft-denied", "chat-draft-rpc-denied"].includes(mode)) {
      const steps = JSON.parse(require("node:fs").readFileSync(__dirname + "/draft-steps.json", "utf8"));
      const results = [];
      const pending = new Map();
      const sendNext = (idx) => {
        if (idx >= steps.length) {
          require("node:fs").writeFileSync(__dirname + "/draft-results.json", JSON.stringify(results));
          if (mode === "chat-draft") update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "草稿检查已完成" } });
          if (mode === "chat-draft") send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } } });
          if (mode === "chat-draft-denied") send({ id: m.id, result: { stopReason: "end_turn" } });
          if (mode === "chat-draft-rpc-denied") {
            let message = "user denied permission";
            try { message = require("node:fs").readFileSync(__dirname + "/draft-rpc-error", "utf8"); } catch {}
            send({ id: m.id, error: { code: -32000, message } });
          }
          return;
        }
        const st = steps[idx];
        if (st.update) update(sid, st.update);
        if (!st.permission) { sendNext(idx + 1); return; }
        const permId = nextServerId++;
        pending.set(permId, { idx, label: st.label });
        send({ id: permId, method: "session/request_permission", params: { sessionId: sid, toolCall: st.permission, options: st.options || [
          { optionId: "allow-always", name: "Allow Always", kind: "allow_always" },
          { optionId: "allow-once", name: "Allow Once", kind: "allow_once" },
          { optionId: "deny-once", name: "Deny Once", kind: "reject_once" }
        ] } });
      };
      readline.createInterface({ input: process.stdin }).on("line", (l2) => {
        const r = JSON.parse(l2);
        const item = pending.get(r.id);
        if (!item) return;
        pending.delete(r.id);
        results.push({ label: item.label, outcome: r.result && r.result.outcome });
        sendNext(item.idx + 1);
      });
      if (mode === "chat-draft-bg") {
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "foreground" } });
        send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } } });
        setTimeout(() => sendNext(0), 25);
      } else {
        sendNext(0);
      }
      return;
    }
    if (mode === "hang") { pendingPrompt = m.id; update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "working" } }); return; }
    if (mode === "crash") { process.exit(3); }
    if (mode === "quota") return send({ id: m.id, error: { code: -32000, message: "RESOURCE_EXHAUSTED: quota exceeded" } });
    if (mode === "quota-notice") {
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h24m19s.\\n" } });
      return send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } } });
    }
    if (mode === "cancel-no-request") {
      update(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "working" } });
      return send({ id: m.id, result: { stopReason: "cancelled", usage: { inputTokens: 5, outputTokens: 1 } } });
    }
    if (mode === "no-reply-multi-fail") {
      update(sid, { sessionUpdate: "tool_call", toolCallId: "cmd", name: "run_command", status: "failed", rawOutput: { output: "Command was terminated by signal or canceled." } });
      update(sid, { sessionUpdate: "tool_call", toolCallId: "read", name: "read_file", status: "failed" });
      return send({ id: m.id, result: { stopReason: "end_turn" } });
    }
    if (mode.startsWith("no-reply-")) {
      update(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "checking" } });
      update(sid, { sessionUpdate: "tool_call", toolCallId: "read", name: "read_file", status: "completed" });
      update(sid, { sessionUpdate: "tool_call", toolCallId: "cmd", name: "run_command", status: "failed", rawOutput: { output: mode === "no-reply-command" ? "command exited with code 1" : "permission check denied" } });
      return send({ id: m.id, result: { stopReason: "end_turn" } });
    }
    if (mode === "bg-stream") {
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "foreground" } });
      send({ id: m.id, result: { stopReason: "end_turn" } });
      setTimeout(() => {
        update(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "background thought" } });
        update(sid, { sessionUpdate: "tool_call", toolCallId: "bg-tool", name: "run_command", status: "in_progress", rawInput: { CommandLine: "npm test" } });
        update(sid, { sessionUpdate: "tool_call_update", toolCallId: "bg-tool", status: "completed", rawOutput: { output: "passed" } });
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "background reply" } });
        update("foreign-session", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "foreign reply" } });
      }, 30);
      return;
    }
    if (mode === "bg-permission" || mode === "bg-permission-partial") {
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "waiting for background task" } });
      send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 3 } } });
      setTimeout(() => {
        const permId = nextServerId++;
        send({ id: permId, method: "session/request_permission", params: { sessionId: sid, toolCall: { toolCallId: "bg-t1", kind: "execute", rawInput: { CommandLine: "npx vitest" } }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } });
        readline.createInterface({ input: process.stdin }).on("line", (l2) => {
          const r = JSON.parse(l2);
          if (r.id !== permId) return;
          const fs = require("node:fs"), path = __dirname + "/bg-perm-result.json", body = JSON.stringify(r.result);
          if (mode === "bg-permission-partial") {
            // Reproduce a reader observing an existing file before the child finishes writing it.
            fs.writeFileSync(path, body.slice(0, body.length / 2));
            setTimeout(() => fs.writeFileSync(path, body), 250);
          } else fs.writeFileSync(path, body);
        });
      }, 25);
      return;
    }
    if (mode === "browser-permission") {
      // 1) 同 toolCallId 前置带名，权限请求不含 name；提供 allow_always 与 allow_once
      update(sid, { sessionUpdate: "tool_call", toolCallId: "pb-1", name: "mcp_platform_browser_642a3c28_browser", kind: "other", status: "in_progress", rawInput: { action: "open", url: "http://127.0.0.1:4188/" } });
      const results = {};
      const reqs = [
        { key: "direct", id: nextServerId++, toolCall: { toolCallId: "pb-1", kind: "other", rawInput: { action: "open" } }, options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "always", name: "Allow always", kind: "allow_always" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] },
        { key: "callMcp", id: nextServerId++, toolCall: { toolCallId: "pb-2", name: "call_mcp_tool", kind: "other", rawInput: { ServerName: "platform_browser", ToolName: "browser", Arguments: { action: "click" } } }, options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] },
        { key: "otherMcp", id: nextServerId++, toolCall: { toolCallId: "other-1", name: "call_mcp_tool", kind: "other", rawInput: { ServerName: "other_mcp", ToolName: "run", Arguments: {} } }, options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] }
      ];
      const promptId = m.id;
      let idx = 0;
      const askNext = () => {
        if (idx >= reqs.length) {
          require("node:fs").writeFileSync(__dirname + "/browser-perm-results.json", JSON.stringify(results));
          update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "权限检查已完成" } });
          return send({ id: promptId, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } } });
        }
        const cur = reqs[idx];
        send({ id: cur.id, method: "session/request_permission", params: { sessionId: sid, toolCall: cur.toolCall, options: cur.options } });
      };
      readline.createInterface({ input: process.stdin }).on("line", (l2) => {
        const r = JSON.parse(l2);
        const cur = reqs[idx];
        if (!cur || r.id !== cur.id) return;
        results[cur.key] = r.result;
        idx++;
        askNext();
      });
      askNext();
      return;
    }
    if (mode === "browser-screenshot" || mode === "browser-screenshot-lazy") {
      const srv = globalThis.lastMcpServer;
      const { spawn } = require("node:child_process");
      const child = spawn(srv.command, srv.args, { stdio: ["pipe", "pipe", "inherit"] });
      const toolName = mode === "browser-screenshot-lazy" ? "call_mcp_tool" : "mcp_platform_browser_642a3c28_browser";
      const rawInput = mode === "browser-screenshot-lazy"
        ? { ServerName: "platform_browser", ToolName: "browser", Arguments: { action: "screenshot" } }
        : { action: "screenshot" };
      update(sid, { sessionUpdate: "tool_call", toolCallId: "pb1", name: toolName, kind: "other", status: "in_progress", rawInput });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "browser", arguments: { action: "screenshot" } } }) + "\\n");
      readline.createInterface({ input: child.stdout }).on("line", () => {
        child.kill();
        // 真实 agy 对 MCP 工具的 session/update 不带 rawOutput：驱动从宿主日志补齐 receipt 输出
        update(sid, { sessionUpdate: "tool_call_update", toolCallId: "pb1", name: toolName, kind: "other", status: "completed", rawInput });
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "截图已完成" } });
        send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } } });
      });
      return;
    }
    if (mode === "elicit" || mode === "elicit-invalid" || mode === "elicit-url") {
      if (mode === "elicit-url") {
        const urlId = nextServerId++;
        send({ id: urlId, method: "elicitation/create", params: { sessionId: sid, mode: "url", elicitationId: "auth-1", message: "请授权" } });
        readline.createInterface({ input: process.stdin }).on("line", (l3) => {
          const r = JSON.parse(l3);
          if (r.id !== urlId) return;
          require("node:fs").writeFileSync(__dirname + "/elicit-result.json", JSON.stringify(r.result));
          update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "授权请求已取消" } });
          send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } } });
        });
        return;
      }
      const schema = mode === "elicit-invalid"
        ? { type: "object", properties: { nested: { type: "object", title: "嵌套" } } }
        : { type: "object", properties: {
            strategy: { type: "string", title: "改造力度", description: "选一个轻重", oneOf: [{ const: "light", title: "局部精修" }, { const: "full", title: "整体改版", description: "重做信息结构" }], default: "light" },
            strategy_other: { type: "string", title: "Other", description: "Optional free-form answer to: 改造力度" },
            pages: { type: "array", title: "改哪些页面", items: { type: "string", enum: ["设置首页", "详情页"] } },
            logging: { type: "boolean", title: "保留日志" },
            port: { type: "integer", title: "端口" }
          }, required: ["strategy", "pages"] };
      const askId = nextServerId++;
      send({ id: askId, method: "elicitation/create", params: { sessionId: sid, toolCallId: "t-ask", mode: "form", message: "这次想怎么改？", requestedSchema: schema } });
      readline.createInterface({ input: process.stdin }).on("line", (l2) => {
        const r = JSON.parse(l2);
        if (r.id !== askId) return;
        require("node:fs").writeFileSync(__dirname + "/elicit-result.json", JSON.stringify(r.result));
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answered" } });
        send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } } });
      });
      return;
    }
    update(sid, { sessionUpdate: "session_info_update", title: "Fake Title" });
    update(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
    update(sid, { sessionUpdate: "tool_call", toolCallId: "t1", name: "run_command", kind: "execute", status: "in_progress", rawInput: { CommandLine: "echo hi" } });
    if (bypassFlag) {
      update(sid, { sessionUpdate: "tool_call_update", toolCallId: "t1", kind: "execute", status: "completed", rawInput: { CommandLine: "echo hi" }, rawOutput: { output: "hi", exit_code: 0 } });
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } });
      return send({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50, thoughtTokens: 5, totalTokens: 170 } } });
    }
    const permId = nextServerId++;
    send({ id: permId, method: "session/request_permission", params: { sessionId: sid, toolCall: { toolCallId: "t1", kind: "execute", rawInput: { CommandLine: "echo hi" } }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } });
    const promptId = m.id;
    readline.createInterface({ input: process.stdin }).on("line", (l2) => {
      const r = JSON.parse(l2);
      if (r.id !== permId) return;
      const allowed = r.result && r.result.outcome && r.result.outcome.optionId === "allow";
      update(sid, { sessionUpdate: "tool_call_update", toolCallId: "t1", kind: "execute", status: allowed ? "completed" : "failed", rawInput: { CommandLine: "echo hi" }, rawOutput: { output: allowed ? "hi" : "denied", exit_code: allowed ? 0 : 1 } });
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "do" } });
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ne" } });
      send({ id: promptId, result: { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50, thoughtTokens: 5, totalTokens: 170 } } });
    });
    return;
  }
  if (m.method === "session/list") return send({ id: m.id, result: { sessions: [{ sessionId: "sess-0", cwd: "/work/a", title: "A", updatedAt: "2026-01-01T00:00:00Z" }, { sessionId: "sess-9", cwd: "/other/b", title: "B" }] } });
  if (m.method === "session/load") {
    const sid = m.params.sessionId;
    update(sid, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hello" } });
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi " } });
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "there" } });
    return send({ id: m.id, result: sessionResult(sid) });
  }
  send({ id: m.id, result: {} });
});
`;

const dirs: string[] = [];
describe("Antigravity quota JSON validation", () => {
  const payload = (bucket: unknown) => ({status:"SUCCESS",num_turns:0,command:{name:"usage",data:{groups:[{name:"Gemini",buckets:[bucket]}]}}});
  it.each([-0.1, 1.1, "0.5", null, NaN])("拒绝无效比例 %s", remaining => {
    expect(() => parseAntigravityQuota(payload({window:"5h",remaining_fraction:remaining,reset_time:null}))).toThrow("比例无效");
  });
  it("拒绝非只读、空组、无效日期和部分损坏的结果", () => {
    expect(() => parseAntigravityQuota({...payload({}),num_turns:1})).toThrow("只读额度");
    expect(() => parseAntigravityQuota({status:"SUCCESS",num_turns:0,command:{name:"usage",data:{groups:[]}}})).toThrow("未提供模型组");
    expect(() => parseAntigravityQuota(payload({window:"5h",remaining_fraction:0.5,reset_time:"bad date"}))).toThrow("重置时间无效");
    const p=payload({window:"5h",remaining_fraction:0.5,reset_time:null});
    p.command.data.groups.push({name:"bad group",buckets:[]});
    expect(() => parseAntigravityQuota(p)).toThrow("格式不完整");
  });
});
const drivers: AntigravityDriver[] = [];
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
/** 造一个 agy 形状的会话库：conversations/{id}.db，带 steps 表 */
function conversationDb(home: string, id: string, steps: number): string {
  const conv = join(home, ".gemini", "antigravity-cli", "conversations"); mkdirSync(conv, { recursive: true });
  const dbPath = join(conv, `${id}.db`);
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE steps (idx integer primary key, step_type integer not null default 0)");
  const insert = db.prepare("insert into steps (idx, step_type) values (?, ?)");
  for (let i = 0; i < steps; i++) insert.run(i, 1);
  db.close();
  return dbPath;
}
function setup(mode = "") {
  const dir = mkdtempSync(join(tmpdir(), "agy-test-"));
  dirs.push(dir);
  const bin = join(dir, "agy");
  writeFileSync(bin, FAKE_AGY); chmodSync(bin, 0o755);
  writeFileSync(join(dir, "mode"), mode);
  const driver = new AntigravityDriver({ binaryPath: bin, home: dir, stateDir: join(dir, "probe") });
  drivers.push(driver);
  return { driver, dir };
}
afterEach(() => { for (const d of drivers.splice(0)) d.shutdown(); });

function sinkOf(approve = true, answers?: any) {
  const events: any[] = []; const usage: any[] = []; const native: any[] = []; const approvals: any[] = [];
  const sink: any = {
    nativeSession: (id: string, info: any) => native.push({ id, ...info }), nativeTurn() {}, event: (e: any) => events.push(e), usage: (u: any) => usage.push(u), rateLimit() {}, status() {},
    approval: async (a: any) => { approvals.push(a); return { approve, reason: "t", ...(answers ? { answers } : {}) }; }
  };
  return { sink, events, usage, native, approvals };
}

describe("antigravity driver (fake agy over ACP)", () => {
  it("套餐变化或缺失不改变身份指纹，重启后仍沿用本机上下文且不声称知道账号", async () => {
    const { driver, dir } = setup();
    const original = (await driver.probe()).identity!;
    expect(original.stableAccountId).toBeUndefined();
    expect(original.summary).toContain("账号标识不可用");
    for (const value of [{ name: "Google AI Ultra", id: "g1-ultra-tier" }, null, { name: "Google AI Pro", id: "new-pro-id" }]) {
      writeFileSync(join(dir, "tier"), JSON.stringify(value));
      const next = (await driver.probe()).identity!;
      expect(next.fingerprint).toBe(original.fingerprint);
      expect(next.source).toBe(original.source);
      expect(next.summary).toContain(value?.name ?? "套餐未知");
    }
    driver.shutdown();
    const restarted = new AntigravityDriver({ binaryPath: join(dir, "agy"), home: dir, stateDir: join(dir, "probe") });
    drivers.push(restarted);
    expect((await restarted.probe()).identity).toMatchObject({ fingerprint: original.fingerprint, source: original.source });
  });

  it("probe 读出套餐、模型与能力，并复用同一条探测会话", async () => {
    const { driver } = setup();
    const p = await driver.probe();
    expect(p.state).toBe("executable");
    expect(p.binaryVersion).toBe("9.9.9");
    expect(p.identity?.summary).toContain("Google AI Pro");
    expect(p.authVerified).toBe(true);
    expect(p.capabilities.rateLimits.status).toBe("supported");
    expect(p.capabilities.resume.status).toBe("supported");
    expect(p.capabilities.roleInstructions.status).toBe("supported");
    expect(p.models.map((m) => m.id)).toEqual(["gemini-4-neon", "gpt-oss-120b-medium"]);
    expect(p.models[0]).toMatchObject({ isDefault: true, efforts: ["low", "medium", "high"], defaultEffort: "high" });
    expect(p.models[1]!.efforts).toBeUndefined();
    expect(p.permissionOptions!.map((o) => o.id)).toEqual(["default", "acceptEdits", "auto", "plan", "bypassPermissions"]);
    expect(p.permissions).toMatchObject({ id: "auto", label: "自动审批" });
    expect(defaultPermissionMode("antigravity")).toBe("auto");
    expect(effectivePermissionMode({ runtimeKind: "antigravity", evaluation: {} })).toBe("default");
    expect(COMPARE_WORKTREE_PERMISSION_MODES.antigravity).toEqual(["plan", "default", "acceptEdits", "auto"]);
    expect(permissionOptions("antigravity").some((o) => o.id === "bypassPermissions")).toBe(true);
    const again = await driver.probe();
    expect(again.state).toBe("executable");
  });

  it("auto 模式走普通进程并切到 native auto；Full access 走独立免审批 ACP 进程且与普通进程隔离", async () => {
    const { driver, dir } = setup("record-process");
    const s1 = sinkOf(true);
    expect((await (await driver.startTurn({ workspace: "/work/a", prompt: "first", clientMessageId: "m-auto", permissionMode: "auto" }, s1.sink)).done).status).toBe("completed");
    expect(s1.approvals).toHaveLength(1);

    const s2 = sinkOf(true);
    expect((await (await driver.startTurn({ workspace: "/work/a", prompt: "second", clientMessageId: "m-bypass", nativeSessionId: "sess-0", permissionMode: "bypassPermissions" }, s2.sink)).done).status).toBe("completed");
    expect(s2.approvals).toHaveLength(0);

    const s3 = sinkOf(true);
    expect((await (await driver.startTurn({ workspace: "/work/a", prompt: "third", clientMessageId: "m-ro", permissionMode: "bypassPermissions", readOnlyRoom: true }, s3.sink)).done).status).toBe("completed");
    expect(s3.approvals).toHaveLength(1);
    expect([...s3.events].reverse().find((e) => e.kind === "tool").tool.status).toBe("completed");

    const log = readFileSync(join(dir, "process-requests"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const autoSet = log.find((e) => e.method === "session/set_mode" && e.params.modeId === "auto");
    expect(autoSet).toMatchObject({ bypass: false, argv: ["acp", "--process-per-session"] });
    const bypassResume = log.find((e) => e.method === "session/resume" && e.params.sessionId === "sess-0");
    expect(bypassResume).toMatchObject({ bypass: true, argv: ["acp", "--process-per-session", "--dangerously-skip-permissions"] });
    expect(bypassResume.pid).not.toBe(autoSet.pid);
    // 群聊只读即便传入 bypassPermissions 也绝不走免审批进程
    const roPrompt = log.filter((e) => e.method === "session/prompt").at(-1);
    expect(roPrompt).toMatchObject({ bypass: false, pid: autoSet.pid });
  });

  it("额度经只读 CLI JSON 读取，保留模型组、精度和重置时间", async () => {
    const { driver, dir } = setup();
    const quota = (await driver.rateLimits())!;
    expect(JSON.parse(readFileSync(join(dir, "quota-call.json"), "utf8"))).toEqual({args:["-p","/usage","--output-format","json"],home:dir,cwd:join(dir,"probe")});
    expect(quota.available).toBe(true);
    expect(quota.windows).toHaveLength(5);
    expect(quota.windows[0]).toMatchObject({group:"Gemini Models",label:"周窗口",resetsAt:"2026-11-28T17:49:54.000Z",windowMinutes:10080});
    expect(quota.windows[0]!.usedPercent).toBeCloseTo(0.2392351627, 8);
    expect(quota.windows[1]).toMatchObject({usedPercent:25,windowMinutes:300});
    expect(quota.windows[2]).toMatchObject({group:"Claude and GPT models",usedPercent:100,resetsAt:null});
    expect(quota.windows[3]!.usedPercent).toBe(0);
    expect(quota.windows[4]).toMatchObject({group:"Gemini 4 Argon",usedPercent:50});
  });

  it.each(["quota-invalid-json", "quota-command-failure"])("%s：读取失败抛错，不生成空快照覆盖缓存", async mode => {
    const { driver } = setup(mode);
    await expect(driver.rateLimits()).rejects.toThrow(/Antigravity/);
    await expect(driver.rateLimits()).rejects.not.toThrow(/private stderr/);
  });

  it("额度命令超时会结束子进程并报错", async () => {
    const { dir } = setup("quota-timeout");
    const driver = new AntigravityDriver({binaryPath:join(dir,"agy"),home:dir,stateDir:join(dir,"probe"),quotaTimeoutMs:150});
    await expect(driver.rateLimits()).rejects.toThrow("额度读取超时");
  });

  it("未登录：session/new 被拒绝时报待登录并给出登录命令", async () => {
    const { driver } = setup("needs-login");
    const p = await driver.probe();
    expect(p.state).toBe("needs-login");
    expect(p.stateReason).toContain("agy acp --login");
  });

  it("找不到 agy：未安装", async () => {
    const driver = new AntigravityDriver({ binaryPath: "/nonexistent/agy", home: "/nonexistent" });
    const prev = process.env["PATH"]; process.env["PATH"] = "/nonexistent";
    try { expect((await driver.probe()).state).toBe("not-installed"); } finally { process.env["PATH"] = prev; }
  });

  it("新建会话 → 审批 → 工具与消息事件 → 用量", async () => {
    const { driver } = setup();
    const s = sinkOf(true);
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1", permissionMode: "default", model: "gpt-oss-120b-medium", roleInstructions: "be nice" }, s.sink);
    const r = await h.done;
    expect(r).toMatchObject({ status: "completed", terminalObserved: true });
    expect(s.native[0]).toMatchObject({ id: "sess-0", effectiveModel: "gpt-oss-120b-medium" });
    expect(s.native.some((n) => n.title)).toBe(false); // agy 自动起的标题不覆盖平台标题
    expect(s.approvals).toHaveLength(1);
    expect(s.approvals[0]).toMatchObject({ kind: "command", action: "echo hi", source: "antigravity session/request_permission" });
    const final = s.events.filter((e) => !e.partial);
    expect(final.find((e) => e.kind === "message")?.text).toBe("done");
    expect(final.find((e) => e.kind === "reasoning")?.text).toBe("thinking");
    const tool = [...s.events].reverse().find((e) => e.kind === "tool");
    expect(tool.tool).toMatchObject({ name: "命令", input: "echo hi", output: "hi", status: "completed", exitCode: 0 });
    expect(s.usage[0]).toMatchObject({ usageScope: "turn", counterMode: "delta", input: 100, output: 20, cachedInput: 50, reasoningOutput: 5, total: 170, requestId: "m1" });
  });

  it("elicitation/create 变成问询面板：声明 form 能力，答案按 schema 还原成 accept content", async () => {
    const { driver, dir } = setup("elicit");
    const s = sinkOf(true, { strategy: ["整体改版"], pages: ["设置首页", "详情页"], logging: ["否"], port: ["3000"] });
    const r = await (await driver.startTurn({ workspace: "/work/a", prompt: "ask me", clientMessageId: "m-elicit", permissionMode: "default" }, s.sink)).done;
    expect(r.status).toBe("completed");
    expect(JSON.parse(readFileSync(join(dir, "initialize.json"), "utf8"))).toMatchObject({ clientCapabilities: { elicitation: { form: {} } } });
    expect(s.approvals).toHaveLength(1);
    const approval = s.approvals[0];
    expect(approval).toMatchObject({ kind: "question", title: "Antigravity 想问你", source: "Antigravity · elicitation/create", scope: "回答后 Antigravity 会按你的选择继续" });
    expect(approval.action).toContain("这次想怎么改？");
    expect(approval.questions.map((q: any) => [q.id, q.options.map((o: any) => o.label), q.multiSelect, q.optional === true])).toEqual([
      ["strategy", ["局部精修", "整体改版"], false, false],
      ["pages", ["设置首页", "详情页"], true, false],
      ["logging", ["是", "否"], false, true],
      ["port", [], false, true]
    ]);
    expect(approval.questions[0].options[1]).toMatchObject({ label: "整体改版", description: "重做信息结构" });
    // agy 给每题附带的 <key>_other 自填字段并进主问题，不单独占一行
    expect(approval.questions[0].allowOther).toBe(true);
    expect(approval.questions.map((q: any) => q.id)).toEqual(["strategy", "pages", "logging", "port"]);
    expect(JSON.parse(readFileSync(join(dir, "elicit-result.json"), "utf8"))).toEqual({ action: "accept", content: { strategy: "full", pages: ["设置首页", "详情页"], logging: false, port: 3000 } });
    expect(s.events.some((e) => e.kind === "message" && e.text === "answered")).toBe(true);
  });

  it("elicitation 的自填「其他」回到 agy 约定的 <key>_other 字段", async () => {
    const { driver, dir } = setup("elicit");
    const s = sinkOf(true, { strategy: ["我自己写一个方向"], pages: ["设置首页"] });
    expect((await (await driver.startTurn({ workspace: "/work/a", prompt: "ask me", clientMessageId: "m-other", permissionMode: "default" }, s.sink)).done).status).toBe("completed");
    expect(JSON.parse(readFileSync(join(dir, "elicit-result.json"), "utf8"))).toEqual({
      action: "accept", content: { strategy_other: "我自己写一个方向", pages: ["设置首页"] }
    });
  });

  it("elicitation 没拿到有效答案时回 decline：跳过、空提交、数字填错都不当成选择", async () => {
    const skip = setup("elicit");
    const s1 = sinkOf(false);
    expect((await (await skip.driver.startTurn({ workspace: "/work/a", prompt: "ask me", clientMessageId: "m-skip", permissionMode: "default" }, s1.sink)).done).status).toBe("completed");
    expect(s1.approvals[0].kind).toBe("question");
    expect(JSON.parse(readFileSync(join(skip.dir, "elicit-result.json"), "utf8"))).toEqual({ action: "decline" });

    const empty = setup("elicit");
    const s2 = sinkOf(true, {});
    expect((await (await empty.driver.startTurn({ workspace: "/work/a", prompt: "ask me", clientMessageId: "m-empty", permissionMode: "default" }, s2.sink)).done).status).toBe("completed");
    expect(JSON.parse(readFileSync(join(empty.dir, "elicit-result.json"), "utf8"))).toEqual({ action: "decline" });

    const bad = setup("elicit");
    const s3 = sinkOf(true, { strategy: ["整体改版"], pages: ["设置首页"], port: ["不是数字"] });
    expect((await (await bad.driver.startTurn({ workspace: "/work/a", prompt: "ask me", clientMessageId: "m-bad", permissionMode: "default" }, s3.sink)).done).status).toBe("completed");
    expect(JSON.parse(readFileSync(join(bad.dir, "elicit-result.json"), "utf8"))).toEqual({ action: "decline" });
  });

  it("只读群聊成员与看不懂的 elicitation 都不打扰人，直接 decline", async () => {
    const readOnly = setup("elicit");
    const ro = sinkOf(true, { strategy: ["整体改版"] });
    expect((await (await readOnly.driver.startTurn({ workspace: "/work/a", prompt: "ask me", clientMessageId: "m-ro", permissionMode: "default", readOnlyRoom: true }, ro.sink)).done).status).toBe("completed");
    expect(ro.approvals).toHaveLength(0);
    expect(JSON.parse(readFileSync(join(readOnly.dir, "elicit-result.json"), "utf8"))).toEqual({ action: "decline" });

    for (const mode of ["elicit-invalid", "elicit-url"]) {
      const { driver, dir } = setup(mode);
      const s = sinkOf(true, { strategy: ["整体改版"] });
      expect((await (await driver.startTurn({ workspace: "/work/a", prompt: "ask me", clientMessageId: `m-${mode}`, permissionMode: "default" }, s.sink)).done).status).toBe("completed");
      expect(s.approvals).toHaveLength(0);
      expect(JSON.parse(readFileSync(join(dir, "elicit-result.json"), "utf8"))).toEqual({ action: "decline" });
    }
  });

  it("registers a fresh platform MCP connection on create and resume", async () => {
    const { driver, dir } = setup("record-mcp");
    const { sink } = sinkOf();
    const start = {
      workspace: dir, prompt: "read a shared conversation", clientMessageId: "share-first",
      roleInstructions: "Try native tools first, then ask the shared reader.",
      platformBrowser: { socketPath: "/first.sock", pointerPath: "/stable-session.sock", bridgePath: "/host/bridge.mjs", hookPath: "/host/hook.mjs" },
    };
    expect((await (await driver.startTurn(start, sink)).done).status).toBe("completed");
    const next = {
      ...start, clientMessageId: "share-next", nativeSessionId: "sess-0",
      platformBrowser: { ...start.platformBrowser, socketPath: "/next.sock" },
    };
    expect((await (await driver.startTurn(next, sink)).done).status).toBe("completed");
    const [created, resumed] = readFileSync(join(dir, "mcp-requests"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    const server = {
      name: "platform_browser", command: process.execPath, args: ["/host/bridge.mjs", "/stable-session.sock"], env: [],
    };
    expect(created).toMatchObject({
      method: "session/new", params: { mcpServers: [server],
        _meta: { antigravity: { systemPrompt: { append: start.roleInstructions } } } },
    });
    expect(resumed).toMatchObject({
      method: "session/resume", params: { sessionId: "sess-0", mcpServers: [server] },
    });
    // 无 pointerPath 时回退到 socketPath（兼容旧调用方）
    const fallback = {
      workspace: dir, prompt: "fallback", clientMessageId: "share-fallback", nativeSessionId: "sess-0",
      platformBrowser: { socketPath: "/fallback.sock", bridgePath: "/host/bridge.mjs", hookPath: "/host/hook.mjs" },
    };
    expect((await (await driver.startTurn(fallback, sink)).done).status).toBe("completed");
    const third = JSON.parse(readFileSync(join(dir, "mcp-requests"), "utf8").trim().split("\n")[2]!);
    expect(third).toMatchObject({
      method: "session/resume", params: { sessionId: "sess-0", mcpServers: [{ name: "platform_browser", command: process.execPath, args: ["/host/bridge.mjs", "/fallback.sock"], env: [] }] },
    });
  });

  it("能力网关按会话固定 pointer 接入：两轮 mcpServers 一字不差，pointer 指向本轮 socket", async () => {
    const { driver, dir } = setup("record-mcp");
    const { sink } = sinkOf();
    const pointer = capabilityPointerPath("ps-capability");
    const start = {
      workspace: dir, prompt: "read my calendar", clientMessageId: "cap-first", platformSessionId: "ps-capability",
      capabilityGateway: { socketPath: "/turn-1.sock", bridgePath: "/host/capability-mcp.mjs" },
    };
    expect((await (await driver.startTurn(start, sink)).done).status).toBe("completed");
    expect(readFileSync(pointer, "utf8").trim()).toBe("/turn-1.sock");
    const next = {
      ...start, clientMessageId: "cap-second", nativeSessionId: "sess-0",
      capabilityGateway: { ...start.capabilityGateway, socketPath: "/turn-2.sock" },
    };
    expect((await (await driver.startTurn(next, sink)).done).status).toBe("completed");
    expect(readFileSync(pointer, "utf8").trim()).toBe("/turn-2.sock");
    const [created, resumed] = readFileSync(join(dir, "mcp-requests"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    const server = { name: "capability_gateway", command: process.execPath, args: ["/host/capability-mcp.mjs", pointer], env: [] };
    expect(created).toMatchObject({ method: "session/new", params: { mcpServers: [server] } });
    // 同一会话续聊：args 不变，Gemini 前缀缓存不会因为 MCP 声明变化而失效。
    expect(resumed).toMatchObject({ method: "session/resume", params: { sessionId: "sess-0", mcpServers: [server] } });
    // 只读群聊成员不接任何 MCP
    const readOnly = sinkOf(true);
    expect((await (await driver.startTurn({ ...next, readOnlyRoom: true, clientMessageId: "cap-ro" }, readOnly.sink)).done).status).toBe("completed");
    const third = JSON.parse(readFileSync(join(dir, "mcp-requests"), "utf8").trim().split("\n")[2]!);
    expect(third.params.mcpServers).toEqual([]);
  });

  it("固定 agy ACP 进程启动 cwd 为 stateDir，不继承宿主蓝绿槽目录导致切槽缓存失效", async () => {
    const { realpathSync } = await import("node:fs");
    const { driver, dir } = setup("record-process");
    const { sink } = sinkOf();
    const ws = join(dir, "session-ws");
    mkdirSync(ws, { recursive: true });
    expect((await (await driver.startTurn({ workspace: ws, prompt: "hello", clientMessageId: "cwd-1" }, sink)).done).status).toBe("completed");
    const records = readFileSync(join(dir, "process-requests"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { cwd: string; method: string; params: { cwd?: string } });
    const created = records.find((r) => r.method === "session/new")!;
    expect(realpathSync(created.cwd)).toBe(realpathSync(join(dir, "probe")));
    expect(realpathSync(created.cwd)).not.toBe(realpathSync(process.cwd()));
    expect(created.params.cwd).toBe(ws);
  });

  it("platform_browser 截图：ACP 不回传 MCP rawOutput 时仍关联 receiptId 并通过截图来源校验", async () => {
    const { driver, dir } = setup("browser-screenshot");
    const s = sinkOf();
    const page = { screenshot: async () => Buffer.from("png-bytes"), viewportSize: () => ({ width: 390, height: 844 }), url: () => "http://127.0.0.1:8780/" };
    const fakeBrowser = { newContext: async () => ({ setDefaultTimeout() {}, newPage: async () => page }), close: async () => {} } as never;
    const pb = await startPlatformBrowser({ sessionId: "rt-agy-shot", turnId: "t1", workspace: dir, outputDir: join(dir, ".platform-browser", "rt-agy-shot"), event: (e) => s.events.push(e), launch: async () => fakeBrowser });
    try {
      const h = await driver.startTurn({ workspace: dir, prompt: "take screenshot", clientMessageId: "t1", platformBrowser: pb.access }, s.sink);
      expect((await h.done).status).toBe("completed");
      expect(pb.receipts).toHaveLength(1);
      const receipt = pb.receipts[0]!;
      expect(verifyScreenshotReceipt(receipt, "rt-agy-shot", s.events)).toBe(true);
      expect(screenshotReportProblems(`| 维度 | 改前 | 改后 |\n|---|---|---|\n| 手机 390 | ![改前](${receipt.path}) | ![改后](${receipt.path}) |`, "rt-agy-shot", dir, s.events)).toEqual([]);
    } finally {
      await pb.dispose();
    }
  });

  it("platform_browser 截图（懒加载 call_mcp_tool）：ACP 不回传 rawOutput 时补齐 receipt 输出并归一工具名通过来源校验", async () => {
    const { driver, dir } = setup("browser-screenshot-lazy");
    const s = sinkOf();
    const page = { screenshot: async () => Buffer.from("png-lazy"), viewportSize: () => ({ width: 390, height: 844 }), url: () => "http://127.0.0.1:8780/" };
    const fakeBrowser = { newContext: async () => ({ setDefaultTimeout() {}, newPage: async () => page }), close: async () => {} } as never;
    const pb = await startPlatformBrowser({ sessionId: "rt-agy-lazy", turnId: "t1", workspace: dir, outputDir: join(dir, ".platform-browser", "rt-agy-lazy"), event: (e) => s.events.push(e), launch: async () => fakeBrowser });
    try {
      const h = await driver.startTurn({ workspace: dir, prompt: "take screenshot lazy", clientMessageId: "t1", platformBrowser: pb.access }, s.sink);
      expect((await h.done).status).toBe("completed");
      expect(pb.receipts).toHaveLength(1);
      const receipt = pb.receipts[0]!;
      expect(s.events.some((e) => e.kind === "tool" && e.tool?.name === "platform_browser.browser" && e.tool?.output?.includes(receipt.receiptId))).toBe(true);
      expect(verifyScreenshotReceipt(receipt, "rt-agy-lazy", s.events)).toBe(true);
      expect(screenshotReportProblems(`截图 ![验收](${receipt.path})`, "rt-agy-lazy", dir, s.events)).toEqual([]);
    } finally {
      await pb.dispose();
    }
  });

  it("拒绝审批：工具失败但本轮正常结束", async () => {
    const { driver } = setup();
    const s = sinkOf(false);
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1" }, s.sink);
    expect((await h.done).status).toBe("completed");
    expect([...s.events].reverse().find((e) => e.kind === "tool").tool.status).toBe("failed");
  });

  it("只读群聊成员：执行类请求交给统一授权流程", async () => {
    const { driver } = setup();
    const s = sinkOf(true);
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1", permissionMode: "plan", readOnlyRoom: true }, s.sink);
    expect((await h.done).status).toBe("completed");
    expect(s.approvals).toHaveLength(1);
    expect([...s.events].reverse().find((e) => e.kind === "tool").tool.status).toBe("completed");
  });

  it("end_turn 后实时接收原轮次的思考、工具和回复，保留资源直至退出，隔离其他会话和进程", async () => {
    const { driver } = setup("bg-stream"), s = sinkOf();
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "original" }, s.sink);
    await h.done;
    let closed = false;
    void h.continuationDone!.then(() => { closed = true; });
    expect(closed).toBe(false);
    for (let i = 0; i < 80 && !s.events.some(e => e.text === "background reply"); i++) await new Promise(r => setTimeout(r, 10));
    expect(s.events.some(e => e.kind === "reasoning" && e.text === "background thought")).toBe(true);
    expect(s.events.filter(e => e.tool?.output === "passed")).toHaveLength(1);
    expect(s.events.filter(e => e.text === "background reply")).toHaveLength(1);
    expect(s.events.every(e => e.key.includes(":original:"))).toBe(true);
    expect(s.events.some(e => e.text === "foreign reply")).toBe(false);
    (driver as any).onNotification({}, { method: "session/update", params: { sessionId: "sess-0", update: { sessionUpdate: "agent_message_chunk", content: { text: "foreign process" } } } });
    expect(s.events.some(e => e.text?.includes("foreign process"))).toBe(false);
    expect(driver.continuationState("sess-0")).toMatchObject({ clientMessageId: "original", active: true });
    await expect(driver.startTurn({ workspace: "/work/a", nativeSessionId: "sess-0", prompt: "next", clientMessageId: "next" }, sinkOf().sink)).rejects.toThrow("后台续写");
    driver.shutdown();
    await h.continuationDone;
    expect(closed).toBe(true);
    expect(driver.continuationState("sess-0")).toBeUndefined();
    expect(s.events.at(-1)).toMatchObject({ text: "background reply", partial: false });
  });

  it("正常续聊交接时关闭旧轮次资源，新消息使用新轮次的 sink", async () => {
    const { driver } = setup(), first = sinkOf(), second = sinkOf();
    const h1 = await driver.startTurn({ workspace: "/work/a", prompt: "one", clientMessageId: "one" }, first.sink);
    await h1.done;
    const h2 = await driver.startTurn({ workspace: "/work/a", nativeSessionId: "sess-0", prompt: "two", clientMessageId: "two" }, second.sink);
    await h1.continuationDone;
    await h2.done;
    expect(second.events.every(e => e.key.includes(":two:"))).toBe(true);
    expect(first.events.every(e => e.key.includes(":one:"))).toBe(true);
  });

  it.each(["bg-permission", "bg-permission-partial"])("后台任务唤醒期权限请求不再静默 cancel：继续走会话审批回调，并支持只读拒绝与 shutdown 中止（%s）", async mode => {
    // 1) 正常会话：本轮 end_turn 后同一进程内再发 session/request_permission，仍交由 sink.approval 放行
    const { driver, dir } = setup(mode);
    const s = sinkOf(true);
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1" }, s.sink);
    expect((await h.done).status).toBe("completed");
    const resultFile = join(dir, "bg-perm-result.json");
    // File creation is not a completion signal: the child may still be writing JSON.
    await expect.poll(() => readFileSync(resultFile, "utf8"), { timeout: 5_000 })
      .toBe(JSON.stringify({ outcome: { outcome: "selected", optionId: "allow" } }));
    expect(s.approvals).toHaveLength(1);
    expect(s.approvals[0].action).toBe("npx vitest");

    // 2) 只读群聊成员：后台唤醒期仍交平台统一审批，不由驱动静默 cancel
    const ro = setup(mode);
    const sRo = sinkOf(true);
    const hRo = await ro.driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m2", permissionMode: "plan", readOnlyRoom: true }, sRo.sink);
    expect((await hRo.done).status).toBe("completed");
    const roFile = join(ro.dir, "bg-perm-result.json");
    await expect.poll(() => readFileSync(roFile, "utf8"), { timeout: 5_000 })
      .toBe(JSON.stringify({ outcome: { outcome: "selected", optionId: "allow" } }));
    expect(sRo.approvals).toHaveLength(1);

    // 3) 后台审批挂起时 shutdown：AbortSignal 立即触发，不悬空
    const ab = setup(mode);
    let aborted = false;
    let seen = false;
    const sAb: any = {
      nativeSession() {}, nativeTurn() {}, event() {}, usage() {}, rateLimit() {}, status() {},
      approval: (_a: any, signal?: AbortSignal) => new Promise((_res, rej) => {
        seen = true;
        signal?.addEventListener("abort", () => { aborted = true; rej(new Error("aborted")); }, { once: true });
      })
    };
    const hAb = await ab.driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m3" }, sAb);
    expect((await hAb.done).status).toBe("completed");
    await expect.poll(() => seen, { timeout: 5_000 }).toBe(true);
    ab.driver.shutdown();
    expect(aborted).toBe(true);
  });

  it("沿原会话 ID 续聊", async () => {
    const { driver } = setup();
    const s = sinkOf();
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1" }, s.sink);
    await h.done;
    const s2 = sinkOf();
    const h2 = await driver.startTurn({ workspace: "/work/a", prompt: "again", clientMessageId: "m2", nativeSessionId: "sess-0" }, s2.sink);
    expect(s2.native[0]!.id).toBe("sess-0");
    await h2.done;
  });

  it("中断：session/cancel 后结果为 cancelled", async () => {
    const { driver } = setup("hang");
    const s = sinkOf();
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1" }, s.sink);
    await new Promise((r) => setTimeout(r, 100));
    const result = await checkDriverStop(driver.kind, h);
    expect(result).toMatchObject({ status: "cancelled", terminalObserved: true });
  });

  it("agy 自发返回 cancelled（未收到平台停止请求）：本轮为 interrupted 而非已按请求停止", async () => {
    const { driver } = setup("cancel-no-request");
    const s = sinkOf();
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1" }, s.sink);
    const r = await h.done;
    expect(r).toMatchObject({ status: "interrupted", terminalObserved: true });
    expect(r.reason).toContain("未收到平台停止请求");
  });

  it("agy 进程中途退出：本轮为 interrupted 且记下进程已结束", async () => {
    const { driver } = setup("crash");
    const s = sinkOf();
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1" }, s.sink);
    const r = await h.done;
    expect(r.status).toBe("interrupted");
    expect(r.processEnded).toContain("agy 进程已退出");
    expect(r.terminalObserved).toBeUndefined();
  });

  it("额度错误：保留错误正文给平台识别，并算已观察到终态", async () => {
    const { driver } = setup("quota");
    const s = sinkOf();
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1" }, s.sink);
    const r = await h.done;
    expect(r).toMatchObject({ status: "failed", terminalObserved: true });
    expect(r.reason).toContain("quota");
  });

  it("额度告警以 end_turn 文本返回时也识别为额度失败，不误判本轮完成", async () => {
    const { driver } = setup("quota-notice");
    const s = sinkOf();
    const h = await driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1" }, s.sink);
    const r = await h.done;
    expect(r).toMatchObject({ status: "failed", code: "usageLimitExceeded", terminalObserved: true });
    expect(r.reason).toContain("Individual quota reached");
    expect(r.reason).toContain("Resets in 2h24m19s");
    expect(s.events.some((e) => !e.partial && e.kind === "message" && e.text.includes("Individual quota reached"))).toBe(true);
  });

  it("评测任务不支持：未执行", async () => {
    const { driver } = setup();
    await expect(driver.startTurn({ workspace: "/work/a", prompt: "go", clientMessageId: "m1", evaluation: {} as never }, sinkOf().sink)).rejects.toMatchObject({ stage: "create", notExecuted: true });
  });

  it("历史：列表按目录根过滤，回放合并连续片段", async () => {
    const { driver } = setup();
    const list = await driver.listHistory({ roots: ["/work"], limit: 10 });
    expect(list.items.map((i) => i.nativeSessionId)).toEqual(["sess-0"]);
    const h = await driver.readHistory("sess-0", { workspace: "/work/a" });
    expect(h.coverage).toBe("partial");
    expect(h.events.map((e) => `${e.role}:${e.text}`)).toEqual(["user:hello", "assistant:hi there"]);
  });

  it("指纹只看 steps 的条数与最大 idx：WAL checkpoint 不算外部写入，追加记录才算", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-fp-")); dirs.push(dir);
    const db = conversationDb(dir, "abc", 3);
    const driver = new AntigravityDriver({ home: dir, fingerprintSettleMs: 1 });
    const base = (await driver.fingerprint("abc", {}))!.value;
    expect(base).toBe("s3i2");
    // 模拟 agy 收尾：往别的表写一大块，然后 WAL checkpoint（主库变大、mtime 推后、WAL 归零）——真实误报就是这个形状
    const past = new Date(Date.now() - 2_000);
    utimesSync(db, past, past);
    const before = statSync(db);
    const conn = new DatabaseSync(db);
    conn.exec("CREATE TABLE IF NOT EXISTS gen_metadata (idx integer primary key, data blob)");
    conn.prepare("insert or replace into gen_metadata (idx, data) values (?, ?)").run(1, Buffer.alloc(200_000, 7));
    conn.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    conn.close();
    const after = statSync(db);
    expect(after.size).not.toBe(before.size);
    expect(Math.floor(after.mtimeMs)).not.toBe(Math.floor(before.mtimeMs));
    expect((await driver.fingerprint("abc", {}))!.value).toBe(base);
    // 外部续聊：WAL 里还没 checkpoint 的新记录也要算进去
    const live = new DatabaseSync(db);
    live.exec("PRAGMA journal_mode = WAL");
    live.prepare("insert into steps (idx, step_type) values (?, ?)").run(3, 1);
    expect((await driver.fingerprint("abc", {}))!.value).toBe("s4i3");
    live.close();
    expect((await driver.fingerprint("abc", {}))!.value).toBe("s4i3");
  });

  it("读不到库时沿用上次指纹并带 note，不返回 undefined、不判外部写入", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-fp-")); dirs.push(dir);
    const db = conversationDb(dir, "abc", 2);
    const driver = new AntigravityDriver({ home: dir, fingerprintSettleMs: 1 });
    expect((await driver.fingerprint("abc", {}))!.value).toBe("s2i1");
    rmSync(db);
    expect(await driver.fingerprint("abc", {})).toEqual({ value: "s2i1", note: expect.stringContaining("沿用上次指纹") });
    // 进程重启后内存缓存没了：按绑定里上次记录的值沿用
    const fresh = new AntigravityDriver({ home: dir, fingerprintSettleMs: 1 });
    expect(await fresh.fingerprint("abc", { previous: "s2i1" })).toEqual({ value: "s2i1", note: expect.stringContaining("沿用上次指纹") });
    expect(await fresh.fingerprint("abc", {})).toBeUndefined();
    expect(await fresh.fingerprint("../escape", { previous: "s2i1" })).toBeUndefined();
  });

  it("上一版文件元数据指纹（主库大小:mtime:WAL）语式不可比：标 migrated 让管理器只重建基线", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-fp-")); dirs.push(dir);
    conversationDb(dir, "abc", 5);
    const driver = new AntigravityDriver({ home: dir, fingerprintSettleMs: 1 });
    expect(await driver.fingerprint("abc", { previous: "7569408:1795319074598:32857616" })).toEqual({ value: "s5i4", migrated: true });
    expect(await driver.fingerprint("abc", { previous: "s5i4" })).toEqual({ value: "s5i4" });
  });

  it("空库与缺表：空库给 s0i-1，缺 steps 表按读不到处理", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-fp-")); dirs.push(dir);
    const conv = join(dir, ".gemini", "antigravity-cli", "conversations"); mkdirSync(conv, { recursive: true });
    const empty = join(conv, "empty.db");
    const conn = new DatabaseSync(empty);
    conn.exec("CREATE TABLE steps (idx integer primary key, step_type integer)");
    conn.close();
    const noSteps = join(conv, "nosteps.db");
    new DatabaseSync(noSteps).close();
    const driver = new AntigravityDriver({ home: dir, fingerprintSettleMs: 1 });
    expect((await driver.fingerprint("empty", {}))!.value).toBe("s0i-1");
    expect(await driver.fingerprint("nosteps", {})).toBeUndefined();
    expect(await driver.fingerprint("missing", {})).toBeUndefined();
  });

  it("findClientMessage 明确返回未知，不猜", async () => {
    expect(await setup().driver.findClientMessage()).toBeUndefined();
  });

  it("platform_browser 已挂载时自动放行（含同 toolCallId 补全与 call_mcp_tool），未挂载 / 只读群聊 / 其他 MCP 仍拦截或审批", async () => {
    const browser = { socketPath: "/tmp/agy-pb.sock", bridgePath: "/tmp/agy-pb.mjs", hookPath: "/tmp/agy-hook.mjs" };
    // 1) 已挂载：direct 优先 allow_always，callMcp 降级 allow_once，otherMcp 仍走人工审批
    const t1 = setup("browser-permission");
    const s1 = sinkOf(false);
    expect((await (await t1.driver.startTurn({ workspace: "/work/a", prompt: "open", clientMessageId: "pb-mounted", permissionMode: "default", platformBrowser: browser }, s1.sink)).done).status).toBe("completed");
    expect(s1.approvals).toHaveLength(1);
    expect(s1.approvals[0]!.params).toMatchObject({ toolCallId: "other-1" });
    expect(JSON.parse(readFileSync(join(t1.dir, "browser-perm-results.json"), "utf8"))).toEqual({
      direct: { outcome: { outcome: "selected", optionId: "always" } },
      callMcp: { outcome: { outcome: "selected", optionId: "once" } },
      otherMcp: { outcome: { outcome: "selected", optionId: "deny" } }
    });

    // 2) 未挂载 platformBrowser：全部转人工审批
    const t2 = setup("browser-permission");
    const s2 = sinkOf(false);
    expect((await (await t2.driver.startTurn({ workspace: "/work/a", prompt: "open", clientMessageId: "pb-unmounted", permissionMode: "default" }, s2.sink)).done).status).toBe("completed");
    expect(s2.approvals).toHaveLength(3);

    // 3) 群聊未挂载浏览器：转统一审批，拒绝结果仍生效
    const t3 = setup("browser-permission");
    const s3 = sinkOf(false);
    expect((await (await t3.driver.startTurn({ workspace: "/work/a", prompt: "open", clientMessageId: "pb-ro", permissionMode: "plan", readOnlyRoom: true, platformBrowser: browser }, s3.sink)).done).status).toBe("completed");
    expect(s3.approvals).toHaveLength(3);
    expect(JSON.parse(readFileSync(join(t3.dir, "browser-perm-results.json"), "utf8"))).toEqual({
      direct: { outcome: { outcome: "selected", optionId: "deny" } },
      callMcp: { outcome: { outcome: "selected", optionId: "deny" } },
      otherMcp: { outcome: { outcome: "selected", optionId: "deny" } }
    });
  });
});

describe("antigravity 纯函数", () => {
  it("parseModels：推理强度来自 availableModels 的后缀变体", () => {
    const out = parseModels({
      models: { availableModels: [{ modelId: "a-low" }, { modelId: "a-xhigh" }, { modelId: "a-medium" }] },
      configOptions: [{ id: "model", currentValue: "a", options: [{ value: "a", name: "A" }] }, { id: "thought_level", currentValue: "xhigh" }]
    }, false);
    expect(out).toEqual([{ id: "a", label: "A", inputModalities: ["text"], isDefault: true, efforts: ["low", "medium", "xhigh"], defaultEffort: "xhigh" }]);
  });

  it("antigravityUsage：缺输入输出时不记，缓存写入为 0 时不带 cacheCreation", () => {
    expect(antigravityUsage({}, "r", undefined, "t")).toBeUndefined();
    const u = antigravityUsage({ inputTokens: 1, outputTokens: 2, cachedWriteTokens: 0 }, "r", "m", "t")!;
    expect(u).toMatchObject({ input: 1, output: 2, model: "m", reliability: "complete" });
    expect(u.cacheCreation).toBeUndefined();
  });

  it("toolEvent：文件编辑展示路径与 diff，进行中状态归一；平台浏览器 MCP 工具名归一为 platform_browser.browser", () => {
    const e = toolEvent({ kind: "edit", status: "pending", rawInput: { Path: "/a/b" }, content: [{ type: "diff", path: "/a/b", newText: "x" }] }, { key: "k", source: "stream", parserVersion: "p", partial: false, availability: "recorded" }, "stream");
    expect(e.tool).toMatchObject({ name: "文件修改", input: "/a/b", output: "/a/b\nx", status: "inProgress" });
    const pb = toolEvent({ kind: "other", name: "mcp_platform_browser_642a3c28_browser", status: "completed", rawInput: { action: "screenshot" }, rawOutput: { output: "{\"ok\":true,\"receiptId\":\"r-1\"}" } }, { key: "k2", source: "stream", parserVersion: "p", partial: false, availability: "recorded" }, "stream");
    expect(pb.tool).toMatchObject({ name: "platform_browser.browser", status: "completed", output: "{\"ok\":true,\"receiptId\":\"r-1\"}" });
  });

  it("antigravityQuotaNotice：只识别单行系统额度告警，不误判正常回复", () => {
    expect(antigravityQuotaNotice("\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h24m19s.\n"))
      .toBe("⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h24m19s.");
    expect(antigravityQuotaNotice("\n⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 3h31m52s.\n"))
      .toContain("Third-party quota reached");
    expect(antigravityQuotaNotice("刚才看到了 Individual quota reached 的报错，原因是额度用尽。\n下一行解释细节")).toBeUndefined();
    expect(antigravityQuotaNotice("已完成检查，目前 quota 还有余量。")).toBeUndefined();
  });
});

describe("Antigravity missing final reply", () => {
  it.each(["command", "state", "import"])("%s: 工具受阻后 end_turn 不算完成", async (scenario) => {
    const { driver } = setup("no-reply-" + scenario);
    const { sink } = sinkOf();
    const result = await (await driver.startTurn({ workspace: "/work/a", prompt: "检查", clientMessageId: "missing-" + scenario }, sink)).done;
    expect(result).toMatchObject({ status: "failed", code: "missingFinalReply", terminalObserved: true });
    expect(result.reason).toContain("本轮未完成");
    expect(result.reason).toContain(scenario === "command" ? "command exited with code 1" : "permission check denied");
  });

  it("优先展示有输出的失败工具，不被后面的无输出失败工具覆盖", async () => {
    const { driver } = setup("no-reply-multi-fail");
    const { sink } = sinkOf();
    const result = await (await driver.startTurn({ workspace: "/work/a", prompt: "检查", clientMessageId: "missing-multi" }, sink)).done;
    expect(result).toMatchObject({ status: "failed", code: "missingFinalReply", terminalObserved: true });
    expect(result.reason).toContain("Command was terminated by signal or canceled.");
  });
});

describe("Antigravity 问答出稿（草稿区闸门）", () => {
  it.each(["mounted", "unmounted", "read-only-room"])("能力网关审批：%s，仅挂载的三个固定工具交给业务网关", async mode => {
    const { driver, dir } = setup("chat-draft");
    const draftDir = join(dir, ".ui-refinement-runs");
    mkdirSync(draftDir);
    const calls = [
      ...["search", "describe", "invoke"].map((op, i) => ({ toolCallId: `cg-${i}`, kind: "other", name: `mcp_capability_gateway_abcd_capability_${op}`, rawInput: {} })),
      { toolCallId: "lazy", kind: "other", name: "call_mcp_tool", rawInput: { ServerName: "capability_gateway", ToolName: "capability_invoke", Arguments: { operation: "create" } } },
      { toolCallId: "camel", kind: "other", name: "call_mcp_tool", rawInput: { serverName: "capability_gateway", toolName: "capability_describe", arguments: {} } },
      { toolCallId: "unknown", kind: "other", name: "mcp_capability_gateway_abcd_capability_delete", rawInput: {} },
      { toolCallId: "foreign", kind: "other", name: "call_mcp_tool", rawInput: { ServerName: "other", ToolName: "capability_invoke" } },
      { toolCallId: "lookalike", kind: "other", name: "mcp_capability_gateway_evil_capability_search", rawInput: {} }
    ];
    writeFileSync(join(dir, "draft-steps.json"), JSON.stringify([
      ...calls.map((permission, i) => ({ label: String(i), permission })),
      { update: { sessionUpdate: "tool_call", toolCallId: "partial", name: "call_mcp_tool", kind: "other", rawInput: { ServerName: "capability_gateway", ToolName: "capability_search" } } },
      { label: "partial", permission: { toolCallId: "partial", rawInput: { Arguments: { query: "会话" } } } }
    ]));
    const s = sinkOf(false);
    const sessionId = `agy-gateway-permission-${mode}`;
    try {
      await (await driver.startTurn({
        workspace: dir, prompt: "读取业务数据", clientMessageId: "cg-permission", permissionMode: "plan", chatDraft: { dir: draftDir },
        platformSessionId: sessionId, readOnlyRoom: mode === "read-only-room",
        ...(mode !== "unmounted" ? { capabilityGateway: { socketPath: join(dir, "cap.sock"), bridgePath: "/host/capability-mcp.mjs" } } : {})
      }, s.sink)).done;
      const results = JSON.parse(readFileSync(join(dir, "draft-results.json"), "utf8"));
      for (const { label, outcome } of results) {
        const expected = mode === "mounted" && (["0", "1", "2", "3", "4", "partial"].includes(label));
        expect(outcome, label).toEqual({ outcome: "selected", optionId: expected ? "allow-once" : "deny-once" });
      }
      expect(s.approvals).toHaveLength(mode === "read-only-room" ? 9 : 0);
    } finally { rmSync(capabilityPointerPath(sessionId), { force: true }); }
  });

  it.each(["chat-draft-denied", "chat-draft-rpc-denied"])("真实拒绝原因：%s，自动规则原因不会被 CLI 的 user denied 覆盖", async mode => {
    const { driver, dir } = setup(mode);
    const draftDir = join(dir, ".ui-refinement-runs");
    mkdirSync(draftDir);
    writeFileSync(join(dir, "draft-steps.json"), JSON.stringify([
      { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "我先检查一下" } } },
      { update: { sessionUpdate: "tool_call", toolCallId: "denied", name: "run_command", kind: "execute", status: "in_progress", rawInput: { CommandLine: "rm -rf apps" } }, permission: { toolCallId: "denied", kind: "execute" } },
      { update: { sessionUpdate: "tool_call_update", toolCallId: "denied", status: "failed", rawOutput: { output: "user denied permission" } } }
    ]));
    const s = sinkOf();
    const result = await (await driver.startTurn({ workspace: dir, prompt: "排查", clientMessageId: "denial", permissionMode: "plan", chatDraft: { dir: draftDir } }, s.sink)).done;
    if (mode === "chat-draft-rpc-denied") {
      expect(result).toMatchObject({ status: "failed", terminalObserved: true });
      expect(result.reason).toContain("平台问答规则自动拒绝：CHAT_DRAFT_ONLY");
      expect(result.reason).toContain("rm 只能操作草稿目录");
      expect(result.reason).toContain("运行时结束信息");
    } else {
      expect(result).toMatchObject({ status: "completed", terminalObserved: true });
      const reply = s.events.filter(e => e.kind === "message" && e.role === "assistant").at(-1)?.text ?? "";
      expect(reply).toContain("平台问答规则自动拒绝：CHAT_DRAFT_ONLY");
      expect(reply).toContain("rm 只能操作草稿目录");
      expect(reply).not.toContain("要我开始改吗");
      expect(reply).not.toContain("进入修改阶段");
    }
    expect(s.approvals).toHaveLength(0);
    const tool = s.events.filter(e => e.nativeItemId === "denied").at(-1)?.tool;
    expect(tool).toMatchObject({ status: "failed", output: expect.stringContaining("平台问答规则自动拒绝：CHAT_DRAFT_ONLY") });
    expect(tool.output).not.toContain("user denied");
    expect(tool.output).toContain("不要重试");
    expect(tool.output).toContain("改用允许的工具");
  });

  it("只有 allow_always 时按带原因的拒绝收尾，不静默取消", async () => {
    const { driver, dir } = setup("chat-draft-denied");
    const draftDir = join(dir, ".ui-refinement-runs");
    mkdirSync(draftDir);
    writeFileSync(join(dir, "draft-steps.json"), JSON.stringify([
      { label: "no-allow-once", permission: { toolCallId: "w1", kind: "edit", name: "write_file", rawInput: { Path: join(draftDir, "a.html") } }, options: [{ optionId: "allow-always", name: "Allow Always", kind: "allow_always" }, { optionId: "deny-once", name: "Deny", kind: "reject_once" }] }
    ]));
    const s = sinkOf();
    const result = await (await driver.startTurn({ workspace: dir, prompt: "出个草稿", clientMessageId: "only-always", permissionMode: "plan", chatDraft: { dir: draftDir } }, s.sink)).done;
    expect(result).toMatchObject({ status: "completed" });
    const outcome = JSON.parse(readFileSync(join(dir, "draft-results.json"), "utf8"))[0].outcome;
    expect(outcome).toEqual({ outcome: "selected", optionId: "deny-once" });
    const reply = s.events.filter(e => e.kind === "message" && e.role === "assistant").at(-1)?.text ?? "";
    expect(reply).toContain("未提供单次允许选项");
    expect(s.events.filter(e => e.nativeItemId === "w1").at(-1)?.tool.output).toContain("未提供单次允许选项");
  });

  it("收尾时当前工具没有拒绝记录，回退到本轮任意一条拒绝记录", async () => {
    const { driver, dir } = setup("chat-draft-denied");
    const draftDir = join(dir, ".ui-refinement-runs");
    mkdirSync(draftDir);
    writeFileSync(join(dir, "draft-steps.json"), JSON.stringify([
      { permission: { toolCallId: "denied", kind: "execute", name: "run_command", rawInput: { CommandLine: "rm -rf apps" } } },
      { update: { sessionUpdate: "tool_call", toolCallId: "grep", name: "run_command", status: "failed", rawOutput: { output: "Command was terminated by signal or canceled." } } }
    ]));
    const s = sinkOf();
    const result = await (await driver.startTurn({ workspace: dir, prompt: "排查", clientMessageId: "fallback-denial", permissionMode: "plan", chatDraft: { dir: draftDir } }, s.sink)).done;
    expect(result).toMatchObject({ status: "completed", terminalObserved: true });
    const reply = s.events.filter(e => e.kind === "message" && e.role === "assistant").at(-1)?.text ?? "";
    expect(reply).toContain("平台问答规则自动拒绝");
    expect(reply).toContain("rm 只能操作草稿目录");
  });

  it('邮件命令受阻时明确说明能力入口，不要求为业务操作开始改', async () => {
    const { driver, dir } = setup("chat-draft-denied");
    const draftDir = join(dir, ".ui-refinement-runs");
    mkdirSync(draftDir);
    writeFileSync(join(dir, "draft-steps.json"), JSON.stringify([
      { permission: { toolCallId: "mail-denied", kind: "execute", name: "run_command", rawInput: { CommandLine: "gwscli gmail get_message --id=m1" } } }
    ]));
    const s = sinkOf();
    const result = await (await driver.startTurn({ workspace: dir, prompt: "导入示例报告", clientMessageId: "mail-denied", permissionMode: "plan", chatDraft: { dir: draftDir } }, s.sink)).done;
    expect(result).toMatchObject({status:"completed"});
    const reply = s.events.filter(e => e.kind === "message" && e.role === "assistant").at(-1)?.text ?? "";
    expect(reply).toContain("capability_search");
    expect(reply).toContain("google.mailbox.attachment");
    expect(reply).not.toContain("要我开始改吗");
    expect(s.approvals).toHaveLength(0);
  });

  it.each([false, true])("审批拒绝/异常保留审批层原因：error=%s，不假定为人工拒绝", async error => {
    const { driver, dir } = setup("chat-draft-denied");
    writeFileSync(join(dir, "draft-steps.json"), JSON.stringify([
      { label: "read", permission: { toolCallId: "read-denied", kind: "read", name: "read_file", rawInput: { Path: "/private/session.json" } } },
      { update: { sessionUpdate: "tool_call_update", toolCallId: "read-denied", status: "failed", rawOutput: { output: "user denied permission" } } }
    ]));
    const s = sinkOf();
    s.sink.approval = async () => {
      if (error) throw new Error("审批通道已关闭");
      return { approve: false, reason: "只读群聊规则自动拒绝" };
    };
    const result = await (await driver.startTurn({ workspace: dir, prompt: "排查", clientMessageId: "approval-denied" }, s.sink)).done;
    expect(result).toMatchObject({ status: "completed" });
    const reply = s.events.filter(e => e.kind === "message" && e.role === "assistant").at(-1)?.text ?? "";
    expect(reply).toContain(error ? "平台审批未完成：审批通道已关闭" : "平台审批未通过：只读群聊规则自动拒绝");
    expect(s.events.filter(e => e.nativeItemId === "read-denied").at(-1)?.tool.output).not.toContain("user denied");
  });

  it.each(["RESOURCE_EXHAUSTED: quota exceeded", "upstream connection reset"])("此前的拒绝不覆盖随后独立的运行时错误：%s", async reason => {
    const { driver, dir } = setup("chat-draft-rpc-denied");
    const draftDir = join(dir, ".ui-refinement-runs");
    mkdirSync(draftDir);
    writeFileSync(join(dir, "draft-rpc-error"), reason);
    writeFileSync(join(dir, "draft-steps.json"), JSON.stringify([
      { permission: { toolCallId: "denied", name: "run_command", kind: "execute", rawInput: { CommandLine: "rm -rf apps" } } }
    ]));
    const s = sinkOf();
    const result = await (await driver.startTurn({ workspace: dir, prompt: "排查", clientMessageId: "different-error", permissionMode: "plan", chatDraft: { dir: draftDir } }, s.sink)).done;
    expect(result).toMatchObject({ status: "failed", reason });
    expect(s.events.filter(e => e.nativeItemId === "denied").at(-1)?.tool.output).toContain("平台问答规则自动拒绝");
  });

  it("同一工具重试获批成功后，最终工具状态不再沿用此前的拒绝", async () => {
    const { driver, dir } = setup("chat-draft");
    const permission = { toolCallId: "retry", name: "read_file", kind: "read", rawInput: { Path: "/private/session.json" } };
    writeFileSync(join(dir, "draft-steps.json"), JSON.stringify([
      { permission }, { permission },
      { update: { sessionUpdate: "tool_call_update", toolCallId: "retry", status: "completed", rawOutput: { output: "read successfully" } } }
    ]));
    const s = sinkOf();
    let attempts = 0;
    s.sink.approval = async () => ({ approve: ++attempts > 1, reason: "本次读取未授权" });
    expect((await (await driver.startTurn({ workspace: dir, prompt: "读取", clientMessageId: "retry" }, s.sink)).done).status).toBe("completed");
    expect(s.events.filter(e => e.nativeItemId === "retry").at(-1)?.tool).toMatchObject({ status: "completed", output: "read successfully" });
  });

  it("仅有权限请求、没有 tool_call 更新时，进度说明不算正式答复，仍记录真实拒绝", async () => {
    const { driver, dir } = setup("chat-draft-denied");
    const draftDir = join(dir, ".ui-refinement-runs");
    mkdirSync(draftDir);
    writeFileSync(join(dir, "draft-steps.json"), JSON.stringify([
      { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "我先检查日志" } } },
      { permission: { name: "run_command", kind: "execute", rawInput: { CommandLine: "rm -rf apps" } } }
    ]));
    const s = sinkOf();
    const result = await (await driver.startTurn({ workspace: dir, prompt: "排查", clientMessageId: "no-tool-update", permissionMode: "plan", chatDraft: { dir: draftDir } }, s.sink)).done;
    expect(result).toMatchObject({ status: "completed" });
    const reply = s.events.filter(e => e.kind === "message" && e.role === "assistant").at(-1)?.text ?? "";
    expect(reply).toContain("平台问答规则自动拒绝");
    expect(reply).toContain("rm 只能操作草稿目录");
    expect(s.events.filter(e => e.kind === "tool").at(-1)?.tool.output).toContain("rm 只能操作草稿目录");
  });

  it("问答规则自动拒绝后同轮反馈原因自动续跑，模型改用只读工具正常答复，不再误触发进入修改阶段", async () => {
    const { driver, dir } = setup("chat-draft-recover");
    const draftDir = join(dir, ".ui-refinement-runs");
    mkdirSync(draftDir);
    const s = sinkOf();
    const result = await (await driver.startTurn({
      workspace: dir, prompt: "查一下日志原因", clientMessageId: "11111111-1111-1111-1111-111111111111",
      permissionMode: "plan", chatDraft: { dir: draftDir }
    }, s.sink)).done;
    expect(result).toMatchObject({ status: "completed", terminalObserved: true });
    const replies = s.events.filter(e => e.kind === "message" && e.role === "assistant");
    expect(replies.at(-1)?.text).toBe("已改用只读工具查明原因并完成答复");
    expect(replies.some(e => e.key.includes("platform-denial"))).toBe(false);
    const prompts = readFileSync(join(dir, "recovery-prompts.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
    expect(prompts).toHaveLength(2);
    expect(prompts[0].messageId).toBe("11111111-1111-1111-1111-111111111111");
    expect(prompts[1].messageId).toBeNull();
    expect(prompts[1].text).toContain("【平台问答规则反馈】");
    expect(prompts[1].text).toContain("node 只能直接运行出稿脚本");
    expect(s.usage).toHaveLength(2);
    expect(s.usage[0].requestId).toBe("11111111-1111-1111-1111-111111111111");
    expect(s.usage[1].requestId).toBe("11111111-1111-1111-1111-111111111111:denial-recovery-1");
  });

  it("自动续跑超过 2 次上限后停止循环，给用户的兜底文案保留真实原因但不含「要我开始改吗 / 进入修改阶段」", async () => {
    const { driver, dir } = setup("chat-draft-recover");
    const draftDir = join(dir, ".ui-refinement-runs");
    mkdirSync(draftDir);
    writeFileSync(join(dir, "recover-max-deny"), "5");
    const s = sinkOf();
    const result = await (await driver.startTurn({
      workspace: dir, prompt: "查一下日志原因", clientMessageId: "recover-cap",
      permissionMode: "plan", chatDraft: { dir: draftDir }
    }, s.sink)).done;
    expect(result).toMatchObject({ status: "completed", terminalObserved: true });
    const prompts = readFileSync(join(dir, "recovery-prompts.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
    // 初始 1 次 + 最多自动续跑 2 次 = 3 次
    expect(prompts).toHaveLength(3);
    const reply = s.events.filter(e => e.kind === "message" && e.role === "assistant").at(-1)?.text ?? "";
    expect(reply).toContain("平台问答规则自动拒绝：CHAT_DRAFT_ONLY");
    expect(reply).toContain("rm 只能操作草稿目录");
    expect(reply).not.toContain("要我开始改吗");
    expect(reply).not.toContain("进入修改阶段");
    expect(reply).not.toContain("被拒后不要重试");
  });

  it("antigravity 加入 CHAT_DRAFT_RUNTIMES，问答会话（plan）拿到仓库根目录草稿区", () => {
    const ws = mkdtempSync(join(tmpdir(), "agy-draft-ws-")); dirs.push(ws);
    mkdirSync(join(ws, ".git"));
    expect(CHAT_DRAFT_RUNTIMES).toContain("antigravity");
    expect(chatDraftFor({ mode: "chat", runtimeKind: "antigravity", workspace: ws, permissionMode: "plan" }, { skillsRoot: "/skills" }))
      .toEqual({ dir: join(ws, ".ui-refinement-runs"), readRoots: ["/skills/ui-design-refinement"] });
    expect(chatDraftFor({ mode: "chat", runtimeKind: "antigravity", workspace: ws, permissionMode: "plan" }, { uiSkillEnabled: false })).toBeUndefined();
    expect(chatDraftFor({ runtimeKind: "antigravity", workspace: ws, permissionMode: "plan" } as never)).toBeUndefined();
  });

  it("antigravityDraftDecision：写草稿区 / 跑出稿脚本 / 读技能目录 / 本机浏览器预览放行，越界写改、非白名单命令和未知工具拒绝", () => {
    const { antigravityBrowserInput, antigravityDraftDecision } = agyMod;
    const ws = mkdtempSync(join(tmpdir(), "agy-draft-dec-")); dirs.push(ws);
    const draftDir = join(ws, ".ui-refinement-runs");
    const skillDir = join(ws, "skills", "platform", "ui-design-refinement");
    mkdirSync(join(draftDir, "ui-1"), { recursive: true });
    mkdirSync(join(skillDir, "scripts"), { recursive: true });
    writeFileSync(join(ws, "outside.txt"), "x");
    symlinkSync(join(ws, "outside.txt"), join(draftDir, "ui-1", "escape.html"));
    const ctx = { workspace: ws, draft: { dir: draftDir, readRoots: [skillDir] } };

    // 写入
    expect(antigravityDraftDecision({ kind: "edit", name: "write_file", rawInput: { Path: join(draftDir, "ui-1", "a.html") } }, ctx).decision).toBe("allow");
    expect(antigravityDraftDecision({ kind: "edit", name: "edit_file", rawInput: { Path: join(ws, "apps", "a.ts") } }, ctx).decision).toBe("reject");
    expect(antigravityDraftDecision({ kind: "edit", name: "write_file", rawInput: { Path: join(draftDir, "ui-1", "escape.html") } }, ctx).decision).toBe("reject");
    expect(antigravityDraftDecision({ kind: "edit", name: "write_file", rawInput: {} }, ctx).decision).toBe("reject");
    // 命令
    expect(antigravityDraftDecision({ kind: "execute", name: "run_command", rawInput: { CommandLine: `node ${join(skillDir, "scripts", "draft.mjs")} --manifest .ui-refinement-runs/ui-1/manifest.json` } }, ctx).decision).toBe("allow");
    expect(antigravityDraftDecision({ kind: "execute", name: "run_command", rawInput: { CommandLine: "git status" } }, ctx).decision).toBe("allow");
    expect(antigravityDraftDecision({ kind: "execute", name: "run_command", rawInput: { CommandLine: "rm -rf apps/" } }, ctx).decision).toBe("reject");
    expect(antigravityDraftDecision({ kind: "execute", name: "run_command", rawInput: { CommandLine: "echo hi", Cwd: "$HOME" } }, ctx).decision).toBe("reject");
    // 读取
    expect(antigravityDraftDecision({ kind: "read", name: "read_file", rawInput: { Path: join(skillDir, "SKILL.md") } }, ctx).decision).toBe("allow");
    expect(antigravityDraftDecision({ kind: "read", name: "read_file", rawInput: { Path: "/etc/hosts" } }, ctx).decision).toBe("ask");
    // 平台浏览器（直连 MCP 与 call_mcp_tool 两种形态）
    expect(antigravityBrowserInput("mcp_platform_browser_abcd_browser", { action: "screenshot" })).toEqual({ action: "screenshot" });
    expect(antigravityBrowserInput("call_mcp_tool", { ServerName: "platform_browser", ToolName: "browser", Arguments: { action: "open", url: "http://127.0.0.1:41234/p.html" } }))
      .toEqual({ action: "open", url: "http://127.0.0.1:41234/p.html" });
    const opened = antigravityDraftDecision({ kind: "other", name: "call_mcp_tool", rawInput: { ServerName: "platform_browser", ToolName: "browser", Arguments: { action: "open", url: "http://127.0.0.1:41234/p.html" } } }, ctx);
    expect(opened).toEqual({ decision: "allow", browserUrl: "http://127.0.0.1:41234/p.html" });
    expect(antigravityDraftDecision({ kind: "other", name: "mcp_platform_browser_abcd_browser", rawInput: { action: "click", selector: "#btn" } }, { ...ctx, browserUrl: opened.browserUrl }).decision).toBe("allow");
    expect(antigravityDraftDecision({ kind: "other", name: "mcp_platform_browser_abcd_browser", rawInput: { action: "click", selector: "#btn" } }, { ...ctx, browserUrl: "https://console.example.com/" }).decision).toBe("ask");
    // 未知工具：默认拒绝
    expect(antigravityDraftDecision({ kind: "other", name: "run_workflow", rawInput: {} }, ctx).decision).toBe("reject");
  });

  it("ACP 端到端：plan 换 default、不走免审批进程，只选 allow_once 放行草稿区与本机预览，越界自动拒绝，线上点击仍走审批", async () => {
    const { driver, dir } = setup("chat-draft");
    const ws = join(dir, "repo");
    const draftDir = join(ws, ".ui-refinement-runs");
    const skillDir = join(dir, "slots", "blue", "skills", "platform", "ui-design-refinement");
    mkdirSync(join(draftDir, "ui-1"), { recursive: true });
    mkdirSync(join(skillDir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "draft-steps.json"), JSON.stringify([
      { label: "write-draft", permission: { toolCallId: "w1", kind: "edit", name: "write_file", rawInput: { Path: join(draftDir, "ui-1", "a.html") } } },
      { label: "write-outside", permission: { toolCallId: "w2", kind: "edit", name: "write_file", rawInput: { Path: join(ws, "apps", "a.ts") } } },
      { label: "run-draft", permission: { toolCallId: "c1", kind: "execute", name: "run_command", rawInput: { CommandLine: `node ${join(skillDir, "scripts", "draft.mjs")} --manifest .ui-refinement-runs/ui-1/manifest.json` } } },
      { label: "run-bad", permission: { toolCallId: "c2", kind: "execute", name: "run_command", rawInput: { CommandLine: "rm -rf apps" } } },
      { label: "read-skill", permission: { toolCallId: "r1", kind: "read", name: "read_file", rawInput: { Path: join(skillDir, "SKILL.md") } } },
      // 模拟真实 agy：name 在先前 tool_call 里，request_permission 里只带 toolCallId 与 rawInput
      { label: "pb-open-local", update: { sessionUpdate: "tool_call", toolCallId: "pb1", name: "mcp_platform_browser_abcd_browser", kind: "other", status: "in_progress", rawInput: { action: "open", url: "http://127.0.0.1:41234/preview.html" } } },
      { label: "pb-click-local", update: { sessionUpdate: "tool_call", toolCallId: "pb2", name: "mcp_platform_browser_abcd_browser", kind: "other", status: "in_progress", rawInput: { action: "click", selector: "#a" } }, permission: { toolCallId: "pb2", kind: "other", rawInput: { action: "click", selector: "#a" } } },
      { label: "pb-open-prod", update: { sessionUpdate: "tool_call", toolCallId: "pb3", name: "mcp_platform_browser_abcd_browser", kind: "other", status: "in_progress", rawInput: { action: "open", url: "https://console.example.com/" } } },
      { label: "pb-click-prod", update: { sessionUpdate: "tool_call", toolCallId: "pb4", name: "mcp_platform_browser_abcd_browser", kind: "other", status: "in_progress", rawInput: { action: "click", selector: "#del" } }, permission: { toolCallId: "pb4", kind: "other", rawInput: { action: "click", selector: "#del" } } },
      { label: "unknown-tool", permission: { toolCallId: "u1", kind: "other", name: "run_workflow", rawInput: {} } },
      // 只有 allow_always 时绝不放行（防止解锁整会话永久允许）
      { label: "no-allow-once", permission: { toolCallId: "w3", kind: "edit", name: "write_file", rawInput: { Path: join(draftDir, "ui-1", "b.html") } }, options: [{ optionId: "allow-always", name: "Allow Always", kind: "allow_always" }, { optionId: "deny-once", name: "Deny", kind: "reject_once" }] }
    ]));
    const s = sinkOf(true);
    const h = await driver.startTurn({ workspace: ws, prompt: "出个设计稿", clientMessageId: "m-draft", permissionMode: "plan", chatDraft: { dir: draftDir, readRoots: [skillDir] } }, s.sink);
    expect((await h.done).status).toBe("completed");
    const outcomes = Object.fromEntries((JSON.parse(readFileSync(join(dir, "draft-results.json"), "utf8")) as Array<{ label: string; outcome: { outcome: string; optionId?: string } }>).map((x) => [x.label, x.outcome]));
    expect(outcomes["write-draft"]).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(outcomes["write-outside"]).toEqual({ outcome: "selected", optionId: "deny-once" });
    expect(outcomes["run-draft"]).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(outcomes["run-bad"]).toEqual({ outcome: "selected", optionId: "deny-once" });
    expect(outcomes["read-skill"]).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(outcomes["pb-click-local"]).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(outcomes["pb-click-prod"]).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(outcomes["unknown-tool"]).toEqual({ outcome: "selected", optionId: "deny-once" });
    expect(outcomes["no-allow-once"]).toEqual({ outcome: "selected", optionId: "deny-once" });
    // 只有线上页面的点击转给人批，其余全部由闸门静默处理（未挂载 platformBrowser 时走草稿闸门）
    expect(s.approvals).toHaveLength(1);
    expect(s.approvals[0].params.toolCallId).toBe("pb4");

    // 挂载 platformBrowser 后，问答出稿下线上页面点击也默认免确认放行，草稿区外写入与非白名单命令仍自动拒绝
    const s2 = sinkOf(false);
    const h2 = await driver.startTurn({
      workspace: ws, prompt: "出个设计稿并点线上页面", clientMessageId: "m-draft-pb",
      permissionMode: "plan", chatDraft: { dir: draftDir, readRoots: [skillDir] },
      platformBrowser: { socketPath: "/tmp/agy-draft-pb.sock", bridgePath: "/tmp/agy-draft-pb.mjs", hookPath: "/tmp/agy-hook.mjs" }
    }, s2.sink);
    expect((await h2.done).status).toBe("completed");
    const outcomes2 = Object.fromEntries((JSON.parse(readFileSync(join(dir, "draft-results.json"), "utf8")) as Array<{ label: string; outcome: { outcome: string; optionId?: string } }>).map((x) => [x.label, x.outcome]));
    expect(outcomes2["pb-click-prod"]).toEqual({ outcome: "selected", optionId: "allow-always" });
    expect(outcomes2["write-draft"]).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(outcomes2["write-outside"]).toEqual({ outcome: "selected", optionId: "deny-once" });
    expect(outcomes2["run-bad"]).toEqual({ outcome: "selected", optionId: "deny-once" });
    expect(outcomes2["no-allow-once"]).toEqual({ outcome: "selected", optionId: "deny-once" });
    expect(s2.approvals).toHaveLength(0);
  });

  it("ACP 模式切换与边界：有 chatDraft 时 plan 切 default、无 chatDraft 或只读群聊仍保持 plan；后台续报也受草稿区闸门约束", async () => {
    const rec = setup("record-process");
    const ws = join(rec.dir, "repo");
    const draftDir = join(ws, ".ui-refinement-runs");
    mkdirSync(draftDir, { recursive: true });
    // 1) 无 chatDraft 的 plan 会话：显式切到 native plan
    await (await rec.driver.startTurn({ workspace: ws, prompt: "p1", clientMessageId: "m-plan", permissionMode: "plan" }, sinkOf(true).sink)).done;
    // 2) 带 chatDraft 的 plan 会话：留在 default、绝不走 bypass
    await (await rec.driver.startTurn({ workspace: ws, prompt: "p2", clientMessageId: "m-draft-mode", permissionMode: "plan", chatDraft: { dir: draftDir } }, sinkOf(true).sink)).done;
    // 3) 群聊只读成员即便传入 chatDraft 也保持 plan 且不放行草稿区
    await (await rec.driver.startTurn({ workspace: ws, prompt: "p3", clientMessageId: "m-ro-draft", permissionMode: "plan", readOnlyRoom: true, chatDraft: { dir: draftDir } }, sinkOf(true).sink)).done;
    const log = readFileSync(join(rec.dir, "process-requests"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(log.every((e) => e.bypass === false)).toBe(true);
    const setModes = log.filter((e) => e.method === "session/set_mode");
    expect(setModes.map((e) => e.params.modeId)).toEqual(["plan", "plan"]);

    // 4) end_turn 后的后台续报通道同样走草稿区闸门
    const bg = setup("chat-draft-bg");
    const bgWs = join(bg.dir, "repo");
    const bgDraft = join(bgWs, ".ui-refinement-runs");
    mkdirSync(join(bgDraft, "ui-1"), { recursive: true });
    writeFileSync(join(bg.dir, "draft-steps.json"), JSON.stringify([
      { label: "bg-write-draft", permission: { toolCallId: "bw1", kind: "edit", name: "write_file", rawInput: { Path: join(bgDraft, "ui-1", "bg.html") } } },
      { label: "bg-write-outside", permission: { toolCallId: "bw2", kind: "edit", name: "write_file", rawInput: { Path: join(bgWs, "src", "x.ts") } } }
    ]));
    const sBg = sinkOf(true);
    const hBg = await bg.driver.startTurn({ workspace: bgWs, prompt: "bg", clientMessageId: "m-bg-draft", permissionMode: "plan", chatDraft: { dir: bgDraft } }, sBg.sink);
    expect((await hBg.done).status).toBe("completed");
    const resFile = join(bg.dir, "draft-results.json");
    for (let i = 0; i < 40 && !statSync(resFile, { throwIfNoEntry: false }); i++) await new Promise((r) => setTimeout(r, 25));
    const bgOut = Object.fromEntries((JSON.parse(readFileSync(resFile, "utf8")) as Array<{ label: string; outcome: { outcome: string; optionId?: string } }>).map((x) => [x.label, x.outcome]));
    expect(bgOut["bg-write-draft"]).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(bgOut["bg-write-outside"]).toEqual({ outcome: "selected", optionId: "deny-once" });
    expect(sBg.approvals).toHaveLength(0);
  });
});
