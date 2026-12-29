import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { LocalPrivacyProxy, PrivacyGuardEngine } from "../src/index.js";

interface MockUpstream {
  url: string;
  requests: Array<{ path: string; headers: Record<string, string | string[] | undefined>; body: unknown }>;
  close(): Promise<void>;
}

async function startMockUpstream(
  handler: (req: IncomingMessage, body: unknown, res: ServerResponse) => void
): Promise<MockUpstream> {
  const requests: MockUpstream["requests"] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let parsed: unknown = raw;
      try {
        parsed = raw ? JSON.parse(raw) : undefined;
      } catch {
        /* keep raw */
      }
      requests.push({ path: req.url ?? "/", headers: req.headers, body: parsed });
      handler(req, parsed, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe("LocalPrivacyProxy", () => {
  it("sanitizes OpenAI chat SSE + tool_calls arguments, injects real host API key, and restores split chunks", async () => {
    const secretKey = ["sk", "ant", "api03", "abcdefghijklmnopqrstuvwx"].join("-");
    const phone = ["139", "1234", "9876"].join("");
    const quotedNote = '客户"王总"\n地址';

    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      // 刻意把占位符拆成多段 chunk 返回（含文本与 tool_calls.function.arguments）
      const frames = [
        { id: "c1", choices: [{ index: 0, delta: { role: "assistant", content: "已查到电话 ⟪PII:PH" }, finish_reason: null }] },
        { id: "c1", choices: [{ index: 0, delta: { content: "ONE:1⟫ 和备注 ⟪PII:TERM:1" }, finish_reason: null }] },
        { id: "c1", choices: [{ index: 0, delta: { content: "⟫。" }, finish_reason: null }] },
        { id: "c1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "lookup", arguments: '{"phone":"⟪PII:PHO' } }] }, finish_reason: null }] },
        { id: "c1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'NE:1⟫","note":"⟪PII:TERM:1⟫"}' } }] }, finish_reason: null }] },
        { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }
      ];
      for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
    cleanups.push(() => upstream.close());

    const engine = new PrivacyGuardEngine({
      config: {
        enabled: true,
        defaultProfile: "balanced",
        lexicon: [{ id: "n1", value: quotedNote, entityType: "CUSTOM_TERM", label: "客户备注" }]
      }
    });
    const proxy = new LocalPrivacyProxy({ engine });
    await proxy.start();
    cleanups.push(() => proxy.close());

    const route = proxy.registerRoute({
      sessionId: "sess-openai-1",
      trackerKey: "sess-openai-1:t1",
      upstreamBaseUrl: `${upstream.url}/v1`,
      protocol: "openai",
      upstreamAuth: { headerName: "authorization", headerValue: "Bearer real-host-upstream-key" }
    });

    // 沙箱只持有假 Key，请求本地代理
    const res = await fetch(`${route.proxyBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${route.placeholderApiKey}`
      },
      body: JSON.stringify({
        model: "deepseek-chat",
        stream: true,
        messages: [
          { role: "user", content: `帮我查 ${phone} 的记录` },
          { role: "tool", tool_call_id: "t0", content: `本地文件含密钥 ${secretKey} 和 ${quotedNote}` }
        ]
      })
    });

    expect(res.status).toBe(200);
    // 1. 验证上游收到的是宿主机真 Key，且出网正文完全不含明文敏感信息
    expect(upstream.requests).toHaveLength(1);
    const upReq = upstream.requests[0];
    expect(upReq.path).toBe("/v1/chat/completions"); // 去重双 /v1
    expect(upReq.headers.authorization).toBe("Bearer real-host-upstream-key");
    const upBodyText = JSON.stringify(upReq.body);
    expect(upBodyText).not.toContain(phone);
    expect(upBodyText).not.toContain(secretKey);
    expect(upBodyText).not.toContain(quotedNote);
    expect(upBodyText).toContain("⟪PII:PHONE:1⟫");
    expect(upBodyText).toContain("⟪PII:KEY:1⟫");
    expect(upBodyText).toContain("⟪PII:TERM:1⟫");

    // 2. 验证客户端流式 SSE 收到的正文与 tool_calls 参数全部无感还原且 JSON 合法
    const sseText = await res.text();
    let content = "";
    let toolArgs = "";
    for (const block of sseText.split("\n\n")) {
      const line = block.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") continue;
      const chunk = JSON.parse(payload) as {
        choices?: Array<{ delta?: { content?: string; tool_calls?: Array<{ function?: { arguments?: string } }> } }>;
      };
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) content += delta.content;
      if (delta?.tool_calls?.[0]?.function?.arguments) toolArgs += delta.tool_calls[0].function.arguments;
    }

    expect(content).toBe(`已查到电话 ${phone} 和备注 ${quotedNote}。`);
    expect(JSON.parse(toolArgs)).toEqual({ phone, note: quotedNote });

    const stats = engine.consumeTurnStats("sess-openai-1:t1", { scope: "full-proxy" });
    expect(stats?.protectedCount).toBe(3);
    expect(stats?.restoredCount).toBe(4);
    expect(stats?.items.some((i) => i.channels.includes("tool_output"))).toBe(true);
  });

  it("sanitizes Anthropic Messages SSE (tool_result + input_json_delta + OAuth passthrough)", async () => {
    const idCard = ["310101", "19900101", "1234"].join("");
    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const events: Array<[string, Record<string, unknown>]> = [
        ["message_start", { type: "message_start", message: { id: "m1" } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "证件号是 ⟪PII:" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ID:1⟫" } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu_1", name: "save", input: {} } }],
        ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"id":"⟪PII:I' } }],
        ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'D:1⟫"}' } }],
        ["content_block_stop", { type: "content_block_stop", index: 1 }],
        ["message_stop", { type: "message_stop" }]
      ];
      for (const [name, data] of events) {
        res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
      }
      res.end();
    });
    cleanups.push(() => upstream.close());

    const engine = new PrivacyGuardEngine();
    const proxy = new LocalPrivacyProxy({ engine });
    await proxy.start();
    cleanups.push(() => proxy.close());

    // OAuth 透传模式：不设 upstreamAuth，客户端原 Authorization 头透传到上游
    const route = proxy.registerRoute({
      sessionId: "sess-claude-1",
      upstreamBaseUrl: upstream.url,
      protocol: "anthropic"
    });

    const res = await fetch(`${route.proxyBaseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer claude-oauth-passthrough"
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        stream: true,
        system: "保单分析助手",
        messages: [
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "tu_0", content: `被保人身份证 ${idCard}` }
            ]
          }
        ]
      })
    });

    expect(res.status).toBe(200);
    expect(upstream.requests[0].headers.authorization).toBe("Bearer claude-oauth-passthrough");
    expect(JSON.stringify(upstream.requests[0].body)).not.toContain(idCard);
    expect(JSON.stringify(upstream.requests[0].body)).toContain("⟪PII:ID:1⟫");

    const rawSse = await res.text();
    let textOut = "";
    let jsonOut = "";
    for (const block of rawSse.split("\n\n")) {
      const dataLine = block.split("\n").find((l) => l.startsWith("data:"));
      if (!dataLine) continue;
      const ev = JSON.parse(dataLine.slice(5).trim()) as { type?: string; delta?: { type?: string; text?: string; partial_json?: string } };
      if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") textOut += ev.delta.text ?? "";
      if (ev.type === "content_block_delta" && ev.delta?.type === "input_json_delta") jsonOut += ev.delta.partial_json ?? "";
    }
    expect(textOut).toBe(`证件号是 ${idCard}`);
    expect(JSON.parse(jsonOut)).toEqual({ id: idCard });
  });

  it("handles non-streaming JSON responses and rejects unknown or disposed routes with 401", async () => {
    const email = "alice@private-org.cn";
    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "m-json",
          choices: [{ index: 0, message: { role: "assistant", content: "已发送至 ⟪PII:EMAIL:1⟫" } }]
        })
      );
    });
    cleanups.push(() => upstream.close());

    const engine = new PrivacyGuardEngine();
    const proxy = new LocalPrivacyProxy({ engine });
    await proxy.start();
    cleanups.push(() => proxy.close());

    const route = proxy.registerRoute({
      sessionId: "sess-json-1",
      upstreamBaseUrl: upstream.url,
      protocol: "openai"
    });

    const okRes = await fetch(`${route.proxyBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-test", messages: [{ role: "user", content: `发邮件给 ${email}` }] })
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { choices: Array<{ message: { content: string } }> };
    expect(okJson.choices[0].message.content).toBe(`已发送至 ${email}`);

    // 销毁路由后拒绝访问
    route.dispose();
    const denied = await fetch(`${route.proxyBaseUrl}/v1/chat/completions`, { method: "POST" });
    expect(denied.status).toBe(401);
  });

  it("fails closed: never forwards a raw body when anonymization throws or the body cannot be parsed", async () => {
    const secret = "联系 zhang.san@example.com 讨论报价";
    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    cleanups.push(() => upstream.close());

    const engine = new PrivacyGuardEngine();
    engine.anonymize = async () => {
      throw new Error("vault unavailable");
    };
    const proxy = new LocalPrivacyProxy({ engine });
    await proxy.start();
    cleanups.push(() => proxy.close());
    const anthropic = proxy.registerRoute({ sessionId: "sess-fail-closed-a", upstreamBaseUrl: upstream.url, protocol: "anthropic" });
    const openai = proxy.registerRoute({ sessionId: "sess-fail-closed-o", upstreamBaseUrl: upstream.url, protocol: "openai" });

    // 1) 脱敏抛错
    const thrown = await fetch(`${anthropic.proxyBaseUrl}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-test", messages: [{ role: "user", content: secret }] })
    });
    expect(thrown.status).toBe(400);
    const thrownJson = (await thrown.json()) as { type: string; error: { message: string } };
    expect(thrownJson.type).toBe("error");
    expect(JSON.stringify(thrownJson)).not.toContain("zhang.san");

    // 2) 声明 JSON 但解析不了
    const malformed = await fetch(`${openai.proxyBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: `{"messages":[{"role":"user","content":"${secret}"}`
    });
    expect(malformed.status).toBe(400);

    // 3) 非 JSON 请求体
    const plain = await fetch(`${openai.proxyBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: secret
    });
    expect(plain.status).toBe(400);
    const plainJson = (await plain.json()) as { error: { code: string } };
    expect(plainJson.error.code).toBe("privacy_guard_unsanitized");

    // 4) 压缩过的 JSON（代理读不到明文就不能脱敏）
    const gz = await fetch(`${openai.proxyBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-encoding": "gzip" },
      body: new Uint8Array(gzipSync(JSON.stringify({ messages: [{ role: "user", content: secret }] })))
    });
    expect(gz.status).toBe(400);

    expect(upstream.requests).toHaveLength(0);
    expect(anthropic.getRequestCount()).toBe(0);
    expect(openai.getRequestCount()).toBe(0);
    expect(openai.getRejectedCount()).toBe(3);
  });

  it("合法 JSON 工具参数递归脱敏失败时拦截，不能回退重试后计作成功", async () => {
    const engine = new PrivacyGuardEngine();
    engine.anonymizeJsonValue = async () => { throw new Error("synthetic failure"); };
    let sent = 0;
    const proxy = new LocalPrivacyProxy({ engine, fetchImpl: async () => {
      sent++;
      return Response.json({ ok: true });
    } });
    await proxy.start();
    cleanups.push(() => proxy.close());
    const route = proxy.registerRoute({ sessionId: "nested", upstreamBaseUrl: "https://mock.invalid" });
    const res = await fetch(route.proxyBaseUrl + "/v1/responses", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ instructions: "测试", input: [{ type: "function_call", arguments: '{"text":"测试"}' }] })
    });
    expect(res.status).toBe(400);
    expect(sent).toBe(0);
    expect(route.getRequestCount()).toBe(0);
    expect(route.getRejectedCount()).toBe(1);
  });

  it("仅用经过脱敏且上游成功接收的模型正文作代理生效证据", async () => {
    const engine = new PrivacyGuardEngine();
    let upstreamStatus = 200;
    const proxy = new LocalPrivacyProxy({
      engine, fetchImpl: async () => Response.json({ ok: true }, { status: upstreamStatus })
    });
    await proxy.start();
    cleanups.push(() => proxy.close());
    const route = proxy.registerRoute({ sessionId: "evidence", upstreamBaseUrl: "https://mock.invalid" });
    const send = (body: object, path = "/v1/chat/completions") => fetch(route.proxyBaseUrl + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    });
    const payload = { messages: [{ role: "user", content: "普通示例" }] };
    await fetch(route.proxyBaseUrl + "/v1/models");
    await send({});
    await send({ messages: [{ content: [] }] });
    await send(payload, "/v1/messages/count_tokens");
    upstreamStatus = 503;
    await send(payload);
    expect(route.getRequestCount()).toBe(0);
    upstreamStatus = 200;
    await send(payload);
    expect(route.getRequestCount()).toBe(1);
    await send({ input: [{ type: "function_call", arguments: '{"value":"工具内容"}' }] }, "/v1/responses");
    expect(route.getRequestCount()).toBe(2);
    engine.updateConfig({ enabled: false });
    expect((await send(payload)).status).toBe(400);
    expect(route.getRequestCount()).toBe(2);
    expect(route.getRejectedCount()).toBe(1);
  });

  it("sanitizes OpenAI Responses API SSE output_text and function_call_arguments", async () => {
    const phone = ["139", "1234", "9876"].join("");
    const upstream = await startMockUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const frames: Array<[string, Record<string, unknown>]> = [
        ["response.output_text.delta", { type: "response.output_text.delta", item_id: "i1", output_index: 0, content_index: 0, delta: "已拨打 ⟪PII:PH" }],
        ["response.output_text.delta", { type: "response.output_text.delta", item_id: "i1", output_index: 0, content_index: 0, delta: "ONE:1⟫" }],
        ["response.function_call_arguments.delta", { type: "response.function_call_arguments.delta", item_id: "i2", output_index: 1, delta: '{"tel":"⟪PII:PHONE:' }],
        ["response.function_call_arguments.delta", { type: "response.function_call_arguments.delta", item_id: "i2", output_index: 1, delta: '1⟫"}' }],
        ["response.completed", { type: "response.completed", response: { id: "resp_1", output_text: "已拨打 ⟪PII:PHONE:1⟫", output: [] } }]
      ];
      for (const [ev, data] of frames) res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
      res.end();
    });
    cleanups.push(() => upstream.close());

    const engine = new PrivacyGuardEngine();
    const proxy = new LocalPrivacyProxy({ engine });
    await proxy.start();
    cleanups.push(() => proxy.close());

    const route = proxy.registerRoute({
      sessionId: "sess-resp-1",
      upstreamBaseUrl: `${upstream.url}/v1`,
      protocol: "auto"
    });

    const res = await fetch(`${route.proxyBaseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-5",
        stream: true,
        instructions: "客服助手",
        input: [{ role: "user", content: [{ type: "input_text", text: `回拨 ${phone}` }] }]
      })
    });

    expect(res.status).toBe(200);
    expect(JSON.stringify(upstream.requests[0].body)).not.toContain(phone);
    expect(JSON.stringify(upstream.requests[0].body)).toContain("⟪PII:PHONE:1⟫");

    const sse = await res.text();
    let text = "";
    let args = "";
    let completedText = "";
    for (const block of sse.split("\n\n")) {
      const line = block.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      const ev = JSON.parse(line.slice(5).trim()) as { type?: string; delta?: string; response?: { output_text?: string } };
      if (ev.type === "response.output_text.delta") text += ev.delta ?? "";
      if (ev.type === "response.function_call_arguments.delta") args += ev.delta ?? "";
      if (ev.type === "response.completed") completedText = ev.response?.output_text ?? "";
    }
    expect(text).toBe(`已拨打 ${phone}`);
    expect(JSON.parse(args)).toEqual({ tel: phone });
    expect(completedText).toBe(`已拨打 ${phone}`);
    expect(route.getRequestCount()).toBe(1);
  });
});
