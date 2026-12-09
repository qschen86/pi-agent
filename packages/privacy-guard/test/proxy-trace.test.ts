import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalPrivacyProxy, PrivacyGuardEngine, PrivacyTraceRecorder, type PrivacyTraceRecord } from "../src/index.js";

async function startEchoUpstream(): Promise<{ url: string; close(): Promise<void>; bodies: unknown[] }> {
  const bodies: unknown[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "r1", type: "message", role: "assistant", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, bodies, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const engine = (): PrivacyGuardEngine => new PrivacyGuardEngine({
  config: { enabled: true, defaultProfile: "balanced", lexicon: [], allowlist: [], enablePrivateIp: true, l2Presidio: { enabled: false } }
});

const anthropicBody = (userText: string, assistantText = "好的"): Record<string, unknown> => ({
  model: "claude-sonnet-5-5",
  max_tokens: 64,
  tools: [{ name: "read", description: "read file", input_schema: { type: "object" } }],
  system: [{ type: "text", text: "You are Claude Code.", cache_control: { type: "ephemeral" } }],
  messages: [
    { role: "user", content: [{ type: "text", text: userText, cache_control: { type: "ephemeral" } }] },
    { role: "assistant", content: [{ type: "text", text: assistantText }] }
  ]
});

async function send(proxyBase: string, token: string, body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${proxyBase}/r/${token}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "k" },
    body: JSON.stringify(body)
  });
  await res.text();
}

describe("LocalPrivacyProxy trace", () => {
  it("默认关闭：无 file/sink/sentinel 时 active() 为 false", async () => {
    const upstream = await startEchoUpstream();
    cleanups.push(() => upstream.close());
    const recorder = new PrivacyTraceRecorder({ sentinelFile: "" });
    expect(recorder.enabled).toBe(false);
    expect(recorder.active()).toBe(false);
    const proxy = new LocalPrivacyProxy({ engine: engine(), trace: { sentinelFile: "" } });
    cleanups.push(() => proxy.close());
    await proxy.start();
    const route = proxy.registerRoute({ sessionId: "s-default", upstreamBaseUrl: upstream.url, protocol: "anthropic" });
    await send(proxy.baseUrl, route.routeToken, anthropicBody("hello"));
    expect(upstream.bodies).toHaveLength(1);
  });

  it("运行时开关文件：touch 之后才写 JSONL，删掉就停", async () => {
    const dir = mkdtempSync(join(tmpdir(), "privacy-trace-sentinel-"));
    const sentinel = join(dir, "privacy-trace.on");
    const output = join(dir, "privacy-trace.jsonl");
    const upstream = await startEchoUpstream();
    cleanups.push(() => upstream.close());
    const proxy = new LocalPrivacyProxy({ engine: engine(), trace: { sentinelFile: sentinel } });
    cleanups.push(() => proxy.close());
    await proxy.start();
    const route = proxy.registerRoute({ sessionId: "s-sentinel", upstreamBaseUrl: upstream.url, protocol: "anthropic" });

    await send(proxy.baseUrl, route.routeToken, anthropicBody("未开启"));
    expect(existsSync(output)).toBe(false);

    writeFileSync(sentinel, "");
    await send(proxy.baseUrl, route.routeToken, anthropicBody("已开启"));
    const lines = readFileSync(output, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).sessionId).toBe("s-sentinel");

    rmSync(sentinel);
    await send(proxy.baseUrl, route.routeToken, anthropicBody("又关掉"));
    expect(readFileSync(output, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("记录哈希与 cache_control 位置，并指出相邻请求的第一处消息差异", async () => {
    const upstream = await startEchoUpstream();
    cleanups.push(() => upstream.close());
    const records: PrivacyTraceRecord[] = [];
    const proxy = new LocalPrivacyProxy({ engine: engine(), trace: { sink: (r) => records.push(r), maxMessages: 8 } });
    cleanups.push(() => proxy.close());
    await proxy.start();
    const route = proxy.registerRoute({ sessionId: "s-1", trackerKey: "s-1:turn:1", upstreamBaseUrl: upstream.url, protocol: "anthropic" });

    await send(proxy.baseUrl, route.routeToken, anthropicBody("第一条用户消息"));
    await send(proxy.baseUrl, route.routeToken, anthropicBody("第一条用户消息"));
    await send(proxy.baseUrl, route.routeToken, anthropicBody("第一条用户消息", "换个助手回复"));
    await send(proxy.baseUrl, route.routeToken, anthropicBody("第一条用户消息", "换个助手回复"));

    expect(records).toHaveLength(4);
    const [first, second, third, fourth] = records;
    expect(first!.requestIndex).toBe(1);
    expect(first!.tools?.count).toBe(1);
    expect(first!.system?.cacheControl).toEqual([0]);
    expect(first!.messages?.count).toBe(2);
    expect(first!.messages?.items[0]?.cacheControl).toEqual([0]);
    expect(typeof first!.messages?.items[0]?.sha).toBe("string");
    // 不记录原文
    expect(JSON.stringify(first)).not.toContain("第一条用户消息");
    expect(JSON.stringify(first)).not.toContain("You are Claude Code");

    // 第 2 次完全相同 → 前缀全一致
    expect(second!.firstMismatchIndex).toBe(-1);
    expect(second!.commonMessagePrefix).toBe(2);
    expect(second!.incomingBodySha).toBe(first!.incomingBodySha);
    // 第 3 次只改了 assistant（下标 1）
    expect(third!.firstMismatchIndex).toBe(1);
    expect(third!.commonMessagePrefix).toBe(1);
    expect(third!.toolsChanged).toBe(false);
    expect(third!.systemChanged).toBe(false);
    expect(fourth!.firstMismatchIndex).toBe(-1);
  });

  it("缓存断点往后挪不算内容变化：只有真改了的消息才报差异", () => {
    const records: PrivacyTraceRecord[] = [];
    const recorder = new PrivacyTraceRecorder({ sink: (r) => records.push(r), sentinelFile: "" });
    const msg = (text: string, cc: boolean) => ({ role: "user", content: [{ type: "text", text, ...(cc ? { cache_control: { type: "ephemeral" } } : {}) }] });
    const base = { sessionId: "s-cc", requestIndex: 1, path: "/v1/messages", protocol: "anthropic", incomingBodySha: "a", outgoingBodySha: "a" };
    // 第 1 次断点在 messages[1]；第 2 次多了两条，断点挪到 messages[3]，前两条内容没变
    recorder.record({ ...base, body: { tools: [{ name: "t", cache_control: { type: "ephemeral" } }], messages: [msg("u0", false), msg("u1", true)] } });
    recorder.record({ ...base, requestIndex: 2, body: { tools: [{ name: "t" }], messages: [msg("u0", false), msg("u1", false), msg("u2", false), msg("u3", true)] } });
    expect(records[1]!.toolsChanged).toBe(false);
    expect(records[1]!.firstMismatchIndex).toBe(2);
    expect(records[1]!.commonMessagePrefix).toBe(2);
    expect(records[0]!.messages?.items[1]?.cacheControl).toEqual([0]);
    expect(records[1]!.messages?.items[1]?.cacheControl).toEqual([]);
    // 真改了内容照样报
    recorder.record({ ...base, requestIndex: 3, body: { tools: [{ name: "t" }], messages: [msg("u0", false), msg("改了", false), msg("u2", false), msg("u3", true)] } });
    expect(records[2]!.firstMismatchIndex).toBe(1);
  });

  it("trace 文件从环境变量开启，JSONL 追加且只含指纹", async () => {
    const dir = mkdtempSync(join(tmpdir(), "privacy-trace-"));
    const file = join(dir, "trace.jsonl");
    const prev = process.env["PI_AGENT_PRIVACY_TRACE_FILE"];
    process.env["PI_AGENT_PRIVACY_TRACE_FILE"] = file;
    try {
      const upstream = await startEchoUpstream();
      cleanups.push(() => upstream.close());
      const proxy = new LocalPrivacyProxy({ engine: engine() });
      cleanups.push(() => proxy.close());
      await proxy.start();
      const route = proxy.registerRoute({ sessionId: "s-file", upstreamBaseUrl: upstream.url, protocol: "anthropic" });
      await send(proxy.baseUrl, route.routeToken, anthropicBody("隐私不可入日志 example@example.com"));
      const lines = readFileSync(file, "utf8").trim().split("\n");
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toContain("example@example.com");
      expect(lines[0]).not.toContain("隐私不可入日志");
      const parsed = JSON.parse(lines[0]!) as PrivacyTraceRecord;
      expect(parsed.sessionId).toBe("s-file");
      expect(parsed.messages?.count).toBe(2);
    } finally {
      if (prev === undefined) delete process.env["PI_AGENT_PRIVACY_TRACE_FILE"];
      else process.env["PI_AGENT_PRIVACY_TRACE_FILE"] = prev;
    }
  });
});
