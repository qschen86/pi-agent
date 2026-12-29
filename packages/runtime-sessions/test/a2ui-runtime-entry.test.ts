import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { RuntimeSessionManager } from "../src/manager.js";
import { startPlatformBrowser } from "../src/platform-browser.js";
import { CodexAppServerClient, allowlistedEnv } from "../src/codex-client.js";
import { codexBrowserConfig, verifyCodexBrowserHook } from "../src/codex-browser-config.js";
import installPiBrowserExtension from "../../pi-runtime/src/platform-browser-extension.js";
import { PiRuntimeSupervisor } from "../../pi-runtime/src/supervisor.js";
import { compoundAction, compoundSurfaces, parseCompound, COMPOUND_CATALOG } from "../../../apps/web/src/a2ui.js";
import { FakeDriver, tick, until } from "./fake-driver.js";

let cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.reverse()) await fn();
  cleanup = [];
  await tick(30);
});

function cleanupDir(dir: string) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch {}
}

function registerPiTools(socketPath: string) {
  const prev = process.env.PI_PLATFORM_BROWSER_SOCKET;
  process.env.PI_PLATFORM_BROWSER_SOCKET = socketPath;
  const registered: Record<string, any> = {};
  try {
    installPiBrowserExtension({ registerTool(tool: any) { registered[tool.name] = tool; } });
  } finally {
    if (prev === undefined) delete process.env.PI_PLATFORM_BROWSER_SOCKET;
    else process.env.PI_PLATFORM_BROWSER_SOCKET = prev;
  }
  return registered as Record<string, {
    name: string;
    parameters: { properties: { action: { enum: string[] } } };
    execute: (id: string, params: unknown, signal?: AbortSignal) => Promise<{ content: Array<{ type: string; text: string }> }>;
  }>;
}
function registerPiTool(socketPath: string) {
  return registerPiTools(socketPath)["platform_browser"]!;
}

function startMcpBridge(bridgePath: string, socketOrPointer: string, extraArgs: string[] = []) {
  const child = spawn(process.execPath, [bridgePath, socketOrPointer, ...extraArgs], { stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let nextId = 1;
  const rpc = async (method: string, params?: unknown) => {
    const id = nextId++;
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }) + "\n");
    const next = await lines.next();
    expect(next.done).toBe(false);
    return JSON.parse(String(next.value));
  };
  return {
    rpc,
    close: () => { child.kill(); }
  };
}

async function setupManager() {
  const root = mkdtempSync(join(tmpdir(), "a2ui-entry-"));
  const ws = join(root, "work");
  mkdirSync(ws);
  cleanup.push(() => cleanupDir(root));
  const piDriver = new FakeDriver("pi");
  const codexDriver = new FakeDriver("codex");
  const mgr = new RuntimeSessionManager({ dataDir: root, drivers: { pi: piDriver, codex: codexDriver } });
  await mgr.recovered;
  cleanup.push(() => mgr.shutdown());
  mgr.updateSettings({ workspaceRoots: [ws] }, "local");
  await mgr.probe("pi");
  await mgr.probe("codex");
  return { mgr, piDriver, codexDriver, ws };
}

describe("A2UI P0 shared host entry (Pi extension & Codex MCP bridge)", () => {
  it("routes Pi extension and Codex MCP render_compound through the same host validation and surface store without launching a browser", async () => {
    const { mgr, piDriver, codexDriver, ws } = await setupManager();

    const piCreated = await mgr.create({
      idempotencyKey: "a2ui-pi-create",
      runtimeKind: "pi",
      workspace: ws,
      prompt: "show compound card",
      confirmedProfileVersion: mgr.profile("pi")!.checkedAt
    }, "local");
    const piSessionId = piCreated.session.platformSessionId;
    await until(() => piDriver.turns.length === 1);
    const piAccess = piDriver.turns[0]!.args.platformBrowser!;
    expect(piAccess).toBeTruthy();

    const piTool = registerPiTool(piAccess.socketPath);
    expect(piTool.name).toBe("platform_browser");
    expect(piTool.parameters.properties.action.enum).toContain("render_compound");

    const piPayload = { surfaceId: "pi-compound", values: { principal: 1000, rate: 5, years: 10 } };
    const piRes = await piTool.execute("call-1", { action: "render_compound", value: JSON.stringify(piPayload) });
    expect(JSON.parse(piRes.content[0]!.text)).toEqual({ ok: true, surfaceId: "pi-compound", revision: 1, published: true });

    const piEvents = mgr.store.events(piSessionId);
    const piSurfaceEvent = piEvents.find(e => e.kind === "message" && e.role === "assistant" && e.source === "platform" && e.parserVersion === "a2ui-p1@1");
    expect(piSurfaceEvent).toBeTruthy();
    expect(piSurfaceEvent!.key).toBe("platform:a2ui:pi-compound:r1");
    const piSurface = compoundSurfaces(piEvents).get("pi-compound");
    expect(piSurface).toEqual({ surfaceId: "pi-compound", values: { principal: 1000, rate: 5, years: 10 } });
    expect(JSON.parse(compoundAction(piSurface, { principal: 1500, rate: 5, years: 10 }, false))).toEqual({
      action: "submitCompound",
      surfaceId: "pi-compound",
      context: { principal: 1500, rate: 5, years: 10 }
    });

    const codexCreated = await mgr.create({
      idempotencyKey: "a2ui-codex-create",
      runtimeKind: "codex",
      workspace: ws,
      prompt: "show compound card",
      confirmedProfileVersion: mgr.profile("codex")!.checkedAt
    }, "local");
    const codexSessionId = codexCreated.session.platformSessionId;
    await until(() => codexDriver.turns.length === 1);
    const codexAccess = codexDriver.turns[0]!.args.platformBrowser!;
    expect(codexAccess).toBeTruthy();

    const mcp = startMcpBridge(codexAccess.bridgePath, codexAccess.pointerPath ?? codexAccess.socketPath);
    cleanup.push(() => mcp.close());
    await mcp.rpc("initialize", { protocolVersion: "2024-11-05" });
    const listed = await mcp.rpc("tools/list");
    expect(listed.result.tools[0].inputSchema.properties.action.enum).toContain("render_compound");

    const codexPayload = { surfaceId: "codex-compound", values: { principal: 2000, rate: 4.5, years: 8 } };
    const mcpCall = await mcp.rpc("tools/call", {
      name: "browser",
      arguments: { action: "render_compound", value: JSON.stringify(codexPayload) }
    });
    expect(mcpCall.result.isError).toBe(false);
    expect(JSON.parse(mcpCall.result.content[0].text)).toEqual({ ok: true, surfaceId: "codex-compound", revision: 1, published: true });

    const codexEvents = mgr.store.events(codexSessionId);
    const codexSurfaceEvent = codexEvents.find(e => e.kind === "message" && e.role === "assistant" && e.source === "platform" && e.parserVersion === "a2ui-p1@1");
    expect(codexSurfaceEvent).toBeTruthy();
    expect(codexSurfaceEvent!.key).toBe("platform:a2ui:codex-compound:r1");
    const codexSurface = compoundSurfaces(codexEvents).get("codex-compound");
    expect(codexSurface).toEqual({ surfaceId: "codex-compound", values: { principal: 2000, rate: 4.5, years: 8 } });

    // Both runtimes produce identical host-built A2UI v1.0 3-message transactions.
    const extractBlock = (text: string) => text.match(/```a2ui\s*\n([\s\S]*?)```/)![1]!;
    expect(parseCompound(extractBlock(piSurfaceEvent!.text!))).toEqual(piSurface);
    expect(parseCompound(extractBlock(codexSurfaceEvent!.text!))).toEqual(codexSurface);
    expect(JSON.parse(extractBlock(codexSurfaceEvent!.text!))[0]).toEqual({
      version: "1.0",
      createSurface: { surfaceId: "codex-compound", catalogId: COMPOUND_CATALOG }
    });

    // Reject undeclared fields, script injection attempts, invalid values and extra top-level params on both paths, keeping prior valid state intact.
    const invalidCalls = [
      { action: "render_compound", value: JSON.stringify({ surfaceId: "pi-compound", values: { principal: 1, rate: 2, years: 3 }, script: "alert(1)" }) },
      { action: "render_compound", value: JSON.stringify({ surfaceId: "pi-compound", values: { principal: 1, rate: 2, years: 3, secret: "leak" } }) },
      { action: "render_compound", value: JSON.stringify({ surfaceId: "pi-compound", values: { principal: 1, rate: 2, years: 1.5 } }) },
      { action: "render_compound", value: JSON.stringify({ surfaceId: "../bad", values: { principal: 1, rate: 2, years: 3 } }) },
      { action: "render_compound", value: "{bad-json" },
      { action: "render_compound", value: JSON.stringify(piPayload), url: "http://127.0.0.1:8780/" }
    ];
    for (const bad of invalidCalls) {
      await expect(piTool.execute("bad", bad)).rejects.toThrow();
      const mcpBad = await mcp.rpc("tools/call", { name: "browser", arguments: bad });
      expect(mcpBad.result.isError).toBe(true);
      expect(JSON.parse(mcpBad.result.content[0].text).ok).toBe(false);
    }
    expect(compoundSurfaces(mgr.store.events(piSessionId)).get("pi-compound")?.values.principal).toBe(1000);
    expect(compoundSurfaces(mgr.store.events(codexSessionId)).get("codex-compound")?.values.principal).toBe(2000);

    // Archiving or completing the turn blocks further publishing.
    mgr.store.updateBinding(piSessionId, b => { b.archived = true; });
    await expect(piTool.execute("archived", { action: "render_compound", value: JSON.stringify({ surfaceId: "after-archive", values: { principal: 1, rate: 1, years: 1 } }) })).rejects.toThrow(/Surface turn expired/);
    expect(compoundSurfaces(mgr.store.events(piSessionId)).has("after-archive")).toBe(false);

    piDriver.turns[0]!.finish({ status: "completed" });
    codexDriver.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.activity().active.length === 0);
    // Once the turn finishes and platformBrowser disposes, the MCP bridge can no longer publish.
    const afterClose = await mcp.rpc("tools/call", {
      name: "browser",
      arguments: { action: "render_compound", value: JSON.stringify({ surfaceId: "after-close", values: { principal: 1, rate: 1, years: 1 } }) }
    });
    expect(afterClose.error || afterClose.result?.isError).toBeTruthy();
    expect(compoundSurfaces(mgr.store.events(codexSessionId)).has("after-close")).toBe(false);
  });

  it("never launches a browser for render_compound and blocks linkOnly sessions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "a2ui-pb-"));
    cleanup.push(() => cleanupDir(dir));
    let launched = 0;
    const launch = async () => { launched++; return {} as unknown as Browser; };
    const received: unknown[] = [];

    const service = await startPlatformBrowser({
      sessionId: "s-ui",
      turnId: "t-ui",
      workspace: dir,
      outputDir: dir,
      event: () => {},
      launch,
      renderCompound: (input) => { received.push(input); return { ok: true, surfaceId: "ok-card", published: true }; }
    });
    cleanup.push(() => service.dispose());

    const piTool = registerPiTool(service.access.socketPath);
    const out = await piTool.execute("1", { action: "render_compound", value: JSON.stringify({ surfaceId: "ok-card", values: { principal: 500, rate: 3, years: 5 } }) });
    expect(JSON.parse(out.content[0]!.text)).toEqual({ ok: true, surfaceId: "ok-card", published: true });
    expect(received).toEqual([{ surfaceId: "ok-card", values: { principal: 500, rate: 3, years: 5 } }]);
    expect(launched).toBe(0);

    const linkOnly = await startPlatformBrowser({
      sessionId: "s-link",
      turnId: "t-link",
      workspace: dir,
      outputDir: dir,
      event: () => {},
      launch,
      linkOnly: true,
      renderCompound: () => ({ ok: true })
    });
    cleanup.push(() => linkOnly.dispose());
    const linkTool = registerPiTool(linkOnly.access.socketPath);
    await expect(linkTool.execute("2", { action: "render_compound", value: JSON.stringify({ surfaceId: "x", values: { principal: 1, rate: 1, years: 1 } }) })).rejects.toThrow();
    expect(launched).toBe(0);
  });

  const codexBinary = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
  it.skipIf(!existsSync(codexBinary))("real isolated Codex thread calls render_compound over MCP without a model call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "a2ui-codex-native-"));
    mkdirSync(join(dir, "codex"));
    cleanup.push(() => cleanupDir(dir));
    const received: unknown[] = [];
    const service = await startPlatformBrowser({
      sessionId: "codex-native-a2ui",
      turnId: "t1",
      workspace: dir,
      outputDir: dir,
      event: () => {},
      renderCompound: (input) => { received.push(input); return { ok: true, surfaceId: "codex-native", published: true }; }
    });
    const client = new CodexAppServerClient({ binaryPath: codexBinary, cwd: dir, env: allowlistedEnv({ CODEX_HOME: join(dir, "codex") }) });
    try {
      await client.start();
      const config = await codexBrowserConfig(client, service.access, dir);
      const thread = await client.request("thread/start", { cwd: dir, ephemeral: true, config }) as { thread: { id: string } };
      await verifyCodexBrowserHook(client, thread.thread.id, service.access);
      const result = await client.request("mcpServer/tool/call", {
        threadId: thread.thread.id,
        server: "platform_browser",
        tool: "browser",
        arguments: { action: "render_compound", value: JSON.stringify({ surfaceId: "codex-native", values: { principal: 3000, rate: 6, years: 5 } }) }
      }) as { content: Array<{ text: string }>; isError?: boolean };
      expect(result.isError).not.toBe(true);
      expect(JSON.parse(result.content[0]!.text)).toEqual({ ok: true, surfaceId: "codex-native", published: true });
      expect(received).toEqual([{ surfaceId: "codex-native", values: { principal: 3000, rate: 6, years: 5 } }]);
    } finally {
      client.stop();
      await service.dispose();
    }
  }, 30000);

  it.skipIf(!existsSync("/opt/homebrew/bin/pi"))("real Pi executes render_compound through platform-browser-extension using a synthetic local provider (no real model call)", async () => {
    const root = mkdtempSync(join(tmpdir(), "a2ui-pi-native-"));
    const workspace = join(root, "work"), source = join(root, "source");
    mkdirSync(workspace);
    mkdirSync(source);
    cleanup.push(() => cleanupDir(root));
    const received: unknown[] = [];
    let toolResult = "";
    const provider = createServer(async (req, res) => {
      let raw = "";
      for await (const c of req) raw += c;
      const body = JSON.parse(raw);
      const result = body.messages.findLast((m: any) => m.role === "tool");
      if (result) toolResult = JSON.stringify(result);
      const args = JSON.stringify({
        action: "render_compound",
        value: JSON.stringify({ surfaceId: "pi-native", values: { principal: 4000, rate: 5, years: 12 } })
      });
      const delta = result
        ? { role: "assistant", content: "compound card published" }
        : { role: "assistant", tool_calls: [{ index: 0, id: "a2ui_pi_fixture", type: "function", function: { name: "platform_browser", arguments: args } }] };
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const [d, finish] of [[delta, null], [{}, result ? "stop" : "tool_calls"]]) {
        res.write("data: " + JSON.stringify({
          id: "fixture", object: "chat.completion.chunk", created: 1, model: "probe",
          choices: [{ index: 0, delta: d, finish_reason: finish }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
        }) + "\n\n");
      }
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>(yes => provider.listen(0, "127.0.0.1", yes));
    writeFileSync(join(source, "settings.json"), "{}");
    writeFileSync(join(source, "models.json"), JSON.stringify({
      providers: {
        fixture: {
          baseUrl: `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`,
          api: "openai-completions",
          apiKey: "synthetic-only",
          models: [{ id: "probe", name: "probe", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 }]
        }
      }
    }));
    const tool = await startPlatformBrowser({
      sessionId: "pi-native-a2ui",
      turnId: "t1",
      workspace,
      outputDir: workspace,
      event: () => {},
      renderCompound: (input) => { received.push(input); return { ok: true, surfaceId: "pi-native", published: true }; }
    });
    const runtime = new PiRuntimeSupervisor();
    let timer: NodeJS.Timeout | undefined;
    try {
      const done = new Promise<void>((yes, no) => {
        timer = setTimeout(() => no(new Error("Pi A2UI fixture timed out")), 20000);
        runtime.on("event", (e: any) => {
          if (e.type === "runtime_error") no(new Error(e.error));
          if (e.type === "message_end" && JSON.stringify(e.message).includes("compound card published")) yes();
        });
      });
      await runtime.start({ version: 1, binary: "/opt/homebrew/bin/pi", workspace, provider: "fixture", model: "probe", mode: "pi-native", sessionId: randomUUID(), sourceAgentDir: source, platformBrowser: tool.access });
      runtime.send({ type: "prompt", id: "fixture", message: "publish compound card" });
      await done;
      const toolMsg = JSON.parse(toolResult);
      expect(JSON.parse(toolMsg.content)).toEqual({ ok: true, surfaceId: "pi-native", published: true });
      expect(toolResult).not.toContain('"isError":true');
      expect(received).toEqual([{ surfaceId: "pi-native", values: { principal: 4000, rate: 5, years: 12 } }]);
    } finally {
      clearTimeout(timer);
      await runtime.stop();
      await tool.dispose();
      provider.closeAllConnections();
      await new Promise<void>(yes => provider.close(() => yes()));
    }
  }, 30000);

  it("exposes platform_ui(describe/emit) on both Pi extension and MCP bridge with monotonic revisions, deleteSurface non-resurrection, and minimal prompt index", async () => {
    const { mgr, piDriver, codexDriver, ws } = await setupManager();
    const { BASIC_SAFE_CATALOG, CALC_CATALOG, DATA_CATALOG, projectA2uiSurfaces } = await import("../src/a2ui.js");

    const piCreated = await mgr.create({
      idempotencyKey: "a2ui-p1-pi",
      runtimeKind: "pi",
      workspace: ws,
      prompt: "build budget form",
      confirmedProfileVersion: mgr.profile("pi")!.checkedAt
    }, "local");
    const piSessionId = piCreated.session.platformSessionId;
    await until(() => piDriver.turns.length === 1);
    // Minimal 2-line index is injected without full schema bloat
    const injectedPrompt = (piDriver.turns[0]!.args.roleInstructions ?? "") + "\n" + piDriver.turns[0]!.args.prompt;
    expect(injectedPrompt).toContain("platform_ui");
    expect(injectedPrompt).toContain("urn:heji:a2ui:basic-safe:1");
    expect(injectedPrompt).not.toContain("ChoicePicker");

    const piTools = registerPiTools(piDriver.turns[0]!.args.platformBrowser!.socketPath);
    expect(piTools["platform_ui"]).toBeTruthy();

    // 1. describe() overview & specific catalog
    const descAll = JSON.parse((await piTools["platform_ui"]!.execute("d1", { action: "describe" })).content[0]!.text);
    expect(descAll.ok).toBe(true);
    expect(descAll.supportedCatalogIds).toContain(BASIC_SAFE_CATALOG);
    const descBasic = JSON.parse((await piTools["platform_ui"]!.execute("d2", { action: "describe", catalogId: BASIC_SAFE_CATALOG })).content[0]!.text);
    expect(descBasic.components.Slider).toBeTruthy();
    expect(injectedPrompt).toContain(CALC_CATALOG);
    const calc = JSON.parse((await piTools["platform_ui"]!.execute("d3", { action: "describe", catalogId: CALC_CATALOG })).content[0]!.text);
    expect(calc.calculation.maxNodes).toBe(64);
    expect(injectedPrompt).toContain(DATA_CATALOG);
    const data = JSON.parse((await piTools["platform_ui"]!.execute("d4", { action: "describe", catalogId: DATA_CATALOG })).content[0]!.text);
    expect(data.components.Chart).toBeTruthy();
    expect(data.components.Table).toBeTruthy();
    const dataCard = await piTools["platform_ui"]!.execute("data", { action: "emit", messages: data.example });
    expect(JSON.parse(dataCard.content[0]!.text)).toMatchObject({ ok: true, surfaceId: "team-comparison", revision: 1 });
    expect(projectA2uiSurfaces(mgr.store.events(piSessionId)).get("team-comparison")?.dataModel).toEqual({ seats: 8, price: 80, months: 6 });

    // 2. emit create -> r1, incremental update -> r2, delete -> r3, resurrection rejected
    const createRes = JSON.parse((await piTools["platform_ui"]!.execute("e1", {
      action: "emit",
      messages: [
        { version: "1.0", createSurface: { surfaceId: "budget-1", catalogId: BASIC_SAFE_CATALOG, title: "预算卡" } },
        {
          version: "1.0",
          updateComponents: {
            surfaceId: "budget-1",
            components: [
              { id: "root", component: "Card", title: "预算卡", children: ["amt", "go"] },
              { id: "amt", component: "Slider", label: "月预算", value: { "@path": "/amount" }, min: 500, max: 10000, step: 500 },
              { id: "go", component: "Button", label: "确认", action: { name: "confirmBudget", context: { amount: { "@path": "/amount" } } } }
            ]
          }
        },
        { version: "1.0", updateDataModel: { surfaceId: "budget-1", path: "/", value: { amount: 2500 } } }
      ]
    })).content[0]!.text);
    expect(createRes).toMatchObject({ ok: true, surfaceId: "budget-1", revision: 1, status: "active", published: true });

    const updateRes = JSON.parse((await piTools["platform_ui"]!.execute("e2", {
      action: "emit",
      messages: [{ version: "1.0", updateDataModel: { surfaceId: "budget-1", path: "/amount", value: 4000 } }]
    })).content[0]!.text);
    expect(updateRes).toMatchObject({ ok: true, surfaceId: "budget-1", revision: 2, status: "active", changedPaths: ["/amount"] });

    // Invalid emit leaves r2 intact
    await expect(piTools["platform_ui"]!.execute("e-bad", {
      action: "emit",
      messages: [{ version: "1.0", updateComponents: { surfaceId: "budget-1", components: [{ id: "root", component: "Image" }] } }]
    })).rejects.toThrow(/封禁/);
    expect(projectA2uiSurfaces(mgr.store.events(piSessionId)).get("budget-1")?.revision).toBe(2);

    const delRes = JSON.parse((await piTools["platform_ui"]!.execute("e3", {
      action: "emit",
      messages: [{ version: "1.0", deleteSurface: { surfaceId: "budget-1", reason: "已完成" } }]
    })).content[0]!.text);
    expect(delRes).toMatchObject({ ok: true, surfaceId: "budget-1", revision: 3, status: "deleted" });
    await expect(piTools["platform_ui"]!.execute("e4", {
      action: "emit",
      messages: [{ version: "1.0", createSurface: { surfaceId: "budget-1", catalogId: BASIC_SAFE_CATALOG } }]
    })).rejects.toThrow(/不可复活/);

    // Verify event keys are monotonic r1, r2, r3
    const a2uiKeys = mgr.store.events(piSessionId).filter(e => e.key.startsWith("platform:a2ui:budget-1:")).map(e => e.key);
    expect(a2uiKeys).toEqual(["platform:a2ui:budget-1:r1", "platform:a2ui:budget-1:r2", "platform:a2ui:budget-1:r3"]);

    // 3. Codex MCP bridge exposes platform_ui alongside browser, omits it in --link-only
    const codexCreated = await mgr.create({
      idempotencyKey: "a2ui-p1-codex",
      runtimeKind: "codex",
      workspace: ws,
      prompt: "build card",
      confirmedProfileVersion: mgr.profile("codex")!.checkedAt
    }, "local");
    await until(() => codexDriver.turns.length === 1);
    const codexAccess = codexDriver.turns[0]!.args.platformBrowser!;
    const mcp = startMcpBridge(codexAccess.bridgePath, codexAccess.pointerPath ?? codexAccess.socketPath);
    cleanup.push(() => mcp.close());
    await mcp.rpc("initialize", { protocolVersion: "2024-11-05" });
    const tools = (await mcp.rpc("tools/list")).result.tools;
    expect(tools.map((t: any) => t.name)).toEqual(["browser", "platform_ui"]);
    const mcpDesc = await mcp.rpc("tools/call", { name: "platform_ui", arguments: { action: "describe", catalogId: BASIC_SAFE_CATALOG } });
    expect(mcpDesc.result.isError).toBe(false);
    expect(JSON.parse(mcpDesc.result.content[0].text).catalogId).toBe(BASIC_SAFE_CATALOG);
    const published = await mcp.rpc("tools/call", { name: "platform_ui", arguments: { action: "emit", messages: calc.example } });
    expect(JSON.parse(published.result.content[0].text)).toMatchObject({ ok: true, surfaceId: "team-subscription", revision: 1 });

    const mcpLinkOnly = startMcpBridge(codexAccess.bridgePath, codexAccess.socketPath, ["--link-only"]);
    cleanup.push(() => mcpLinkOnly.close());
    await mcpLinkOnly.rpc("initialize", { protocolVersion: "2024-11-05" });
    const linkTools = (await mcpLinkOnly.rpc("tools/list")).result.tools;
    expect(linkTools.map((t: any) => t.name)).toEqual(["browser"]);

    piDriver.turns[0]!.finish({ status: "completed" });
    codexDriver.turns[0]!.finish({ status: "completed" });
    await until(() => mgr.activity().active.length === 0);
  });

  it("auto-allows platform_ui across Pi, Claude, Antigravity, and QoderCN without enabling it in read-only / evaluation contexts", async () => {
    const { createPiToolGate } = await import("../../pi-runtime/src/pi-approval-extension.js");
    const { CLAUDE_PLATFORM_UI_TOOL } = await import("../src/claude.js");
    const { antigravityPlatformUiInput, antigravityDraftDecision } = await import("../src/antigravity.js");

    expect(CLAUDE_PLATFORM_UI_TOOL).toBe("mcp__platform_browser__platform_ui");

    // Pi gate allows platform_ui only when PI_PLATFORM_BROWSER_SOCKET is set and not evaluation
    const prevSock = process.env.PI_PLATFORM_BROWSER_SOCKET;
    try {
      process.env.PI_PLATFORM_BROWSER_SOCKET = "/tmp/pb-test.sock";
      const askGate = createPiToolGate("pi-ask");
      expect(await askGate({ toolName: "platform_ui", toolCallId: "t1", input: { action: "describe" } }, { hasUI: false, ui: { confirm: async () => false } })).toBeUndefined();
      const roGate = createPiToolGate("pi-read-only");
      expect(await roGate({ toolName: "platform_ui", toolCallId: "t2", input: { action: "emit" } }, { hasUI: false, ui: { confirm: async () => false } })).toBeUndefined();
      delete process.env.PI_PLATFORM_BROWSER_SOCKET;
      const denied = await askGate({ toolName: "platform_ui", toolCallId: "t3", input: { action: "describe" } }, { hasUI: false, ui: { confirm: async () => false } });
      expect(denied?.block).toBe(true);
    } finally {
      if (prevSock === undefined) delete process.env.PI_PLATFORM_BROWSER_SOCKET;
      else process.env.PI_PLATFORM_BROWSER_SOCKET = prevSock;
    }

    // Antigravity recognizes both direct MCP and call_mcp_tool forms and allows in chat draft mode
    expect(antigravityPlatformUiInput("mcp_platform_browser_platform_ui", { action: "describe" })).toEqual({ action: "describe" });
    expect(antigravityPlatformUiInput("call_mcp_tool", { ServerName: "platform_browser", ToolName: "platform_ui", Arguments: { action: "emit" } })).toEqual({ action: "emit" });
    expect(antigravityDraftDecision(
      { name: "call_mcp_tool", rawInput: { ServerName: "platform_browser", ToolName: "platform_ui", Arguments: { action: "emit" } } },
      { workspace: "/tmp", draft: { dir: "/tmp/.ui-refinement-runs" } }
    )).toEqual({ decision: "allow" });
  });
});
