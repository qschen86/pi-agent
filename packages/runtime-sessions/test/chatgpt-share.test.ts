import { chromium } from "playwright";
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { T } from "../../../tests/support/browser.js";
import installPiBrowser from "../../pi-runtime/src/platform-browser-extension.js";
import { readPublicLink } from "../src/public-link-reader.js";
import { readChatGPTShare } from "../src/chatgpt-share.js";
import { startPlatformBrowser } from "../src/platform-browser.js";

const shareId = "01234567-89ab-cdef-0123-456789abcdef";
const url = `https://chatgpt.com/share/${shareId}?ogimg=plain`;

function sharePage(answer: string) {
  const message = (parent: string, role: string, text: string, metadata = {}) => ({
    parent, message: { author: { role }, recipient: "all", metadata, content: { content_type: "text", parts: [text] } },
  });
  const data = {
    current_node: "answer",
    mapping: {
      root: {},
      question: message("root", "user", "Question"),
      hidden: message("question", "assistant", "Hidden", { is_redacted: true }),
      tool: message("hidden", "tool", "Tool output"),
      answer: message("tool", "assistant", answer),
      otherBranch: message("question", "assistant", "Alternate answer"),
    },
  };
  const table: unknown[] = [];
  function encode(value: unknown): number {
    const index = table.length;
    table.push(null);
    if (Array.isArray(value)) table[index] = value.map(encode);
    else if (value && typeof value === "object") {
      table[index] = Object.fromEntries(Object.entries(value).map(([key, item]) => [`_${encode(key)}`, encode(item)]));
    } else table[index] = value;
    return index;
  }
  encode({ loaderData: { "routes/share.$shareId.($action)": { sharedConversationId: shareId, serverResponse: { data } } } });
  return `<script>window.__reactRouterContext.streamController.enqueue(${JSON.stringify(JSON.stringify(table))});</script>`;
}

const pageResponse = (html: string) => new Response(html, { headers: { "content-type": "text/html" } });
const signal = () => new AbortController().signal;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("requests the exact share once and returns the active visible conversation tail", async () => {
  const fetch = vi.fn(async () => pageResponse(sharePage("x".repeat(40_000) + "\n\nLast paragraph")));
  vi.stubGlobal("fetch", fetch);
  const result = await readChatGPTShare(url, signal());
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.truncated).toBe(true);
  expect(result.messages).toEqual([{ role: "assistant", text: "x".repeat(35_984) + "\n\nLast paragraph" }]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(new URL(url), expect.objectContaining({ redirect: "manual" }));
});

it("reports unavailable shares, redirects, and pages without a matching conversation", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.redirect("https://example.com"))
    .mockResolvedValueOnce(pageResponse(sharePage("Wrong conversation")));
  vi.stubGlobal("fetch", fetch);
  expect(await readChatGPTShare("https://example.com/share/" + shareId, signal())).toMatchObject({ code: "INVALID_SHARE_URL" });
  expect(fetch).not.toHaveBeenCalled();
  expect(await readChatGPTShare(url, signal())).toMatchObject({ code: "SHARE_UNAVAILABLE" });
  expect(await readChatGPTShare(url, signal())).toMatchObject({ code: "SHARE_REDIRECTED" });
  expect(await readChatGPTShare(url.replace(shareId, shareId.replace(/^0/, "f")), signal())).toMatchObject({ code: "SHARE_TEXT_UNAVAILABLE" });
});

it("tries the document transport when ChatGPT only supplies link preview metadata", async () => {
  const path = mkdtempSync(join(tmpdir(), "share-document-"));
  try {
    writeFileSync(join(path, "page"), sharePage("Last paragraph"));
    writeFileSync(join(path, "curl"), '#!/bin/sh\nfor last do :; done\n[ "$last" = "$EXPECTED_SHARE_URL" ] || exit 1\n/bin/cat "${0%/*}/page"\n', { mode: 0o700 });
    vi.stubEnv("PATH", path);
    vi.stubEnv("EXPECTED_SHARE_URL", url);
    vi.stubGlobal("fetch", vi.fn(async () => pageResponse('<meta property="og:url"><meta property="og:description">')));
    const result = await readChatGPTShare(url, signal());
    expect(result).toMatchObject({
      ok: true,
      messages: [{ role: "user", text: "Question" }, { role: "assistant", text: "Last paragraph" }],
    });
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

it.each([false, true])("returns the same fallback through Pi and MCP with link-only mode set to %s", async (linkOnly) => {
  const fetch = vi.fn(async () => pageResponse(sharePage("Last paragraph")));
  vi.stubGlobal("fetch", fetch);
  const launch = vi.fn(async () => { throw new Error("Unexpected browser launch"); });
  const dir = mkdtempSync(join(tmpdir(), "share-test-"));
  const service = await startPlatformBrowser({ sessionId: "s", turnId: "t", workspace: dir, outputDir: dir, event() {}, launch, linkOnly });
  const bridge = spawn(process.execPath, [service.access.bridgePath, service.access.socketPath, ...(linkOnly ? ["--link-only"] : [])], { stdio: ["pipe", "pipe", "inherit"] });
  const replies = createInterface({ input: bridge.stdout })[Symbol.asyncIterator]();
  try {
    bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n");
    const listing = JSON.parse((await replies.next()).value!);
    expect(listing.result.tools[0].inputSchema.properties.action.enum).toContain("read_chatgpt_share");
    expect(listing.result.tools[0].inputSchema.properties.action.enum).toContain("read_link");
    if (linkOnly) {
      expect(listing.result.tools[0].inputSchema.properties.action.enum).toEqual(["read_link", "read_chatgpt_share"]);
      bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "browser", arguments: { action: "open", url } } }) + "\n");
      expect(JSON.parse((await replies.next()).value!).result.isError).toBe(true);
    }
    bridge.stdin.write(JSON.stringify({
      jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "browser", arguments: { action: "read_link", url: "http://localhost/" } },
    }) + "\n");
    const blocked = JSON.parse((await replies.next()).value!).result;
    expect(blocked.isError).toBe(true);
    expect(JSON.parse(blocked.content[0].text).code).toBe("LINK_NOT_PUBLIC");
    expect(fetch).not.toHaveBeenCalled();

    const args = { action: "read_link", url };
    vi.stubEnv("PI_PLATFORM_BROWSER_SOCKET", service.access.socketPath);
    const registerTool = vi.fn();
    installPiBrowser({ registerTool });
    const piResult = await registerTool.mock.calls[0]![0].execute("call", args);
    bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "browser", arguments: args } }) + "\n");
    const mcpResult = JSON.parse((await replies.next()).value!).result;
    const expected = {
      ok: true, requestedUrl: url, url, format: "chatgpt", truncated: false,
      messages: [{ role: "user", text: "Question" }, { role: "assistant", text: "Last paragraph" }],
    };
    expect(mcpResult.isError).toBe(false);
    expect(JSON.parse(mcpResult.content[0].text)).toEqual(expected);
    expect(JSON.parse(piResult.content[0].text)).toEqual(expected);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(launch).not.toHaveBeenCalled();

    if (linkOnly) {
      renderFixture('<title>PrivateTitle</title><main>Please log in to view this conversation</main>');
      const error = await registerTool.mock.calls[0]![0].execute("diagnose", args).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).not.toMatch(/PrivateTitle|ogimg|01234567|Please log in/);
      expect(JSON.parse(error.message.split("\n")[1])).toMatchObject({
        code: "SHARE_LOGIN_REQUIRED", diagnostics: { status: 200, dom: { main: 1, loginPrompt: 1 } },
      });
      bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "browser", arguments: args } }) + "\n");
      const failure = JSON.parse((await replies.next()).value!).result;
      expect(failure.isError).toBe(true);
      expect(JSON.parse(failure.content[0].text)).toMatchObject({
        code: "SHARE_LOGIN_REQUIRED", diagnostics: { status: 200, dom: { main: 1, loginPrompt: 1 } },
      });
    }
  } finally {
    const closed = once(bridge, "close");
    bridge.stdin.end();
    bridge.kill();
    await closed;
    await service.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Keep the real Chromium renderer, but serve synthetic share documents entirely offline.
function renderFixture(html: string) {
  vi.stubGlobal("fetch", vi.fn(async () => pageResponse("<main>Loading</main>")));
  const launch = chromium.launch.bind(chromium);
  const requests: string[] = [];
  const browserLaunch = vi.spyOn(chromium, "launch").mockImplementation(async options => {
    const browser = await launch(options);
    const create = browser.newContext.bind(browser);
    vi.spyOn(browser, "newContext").mockImplementation(async settings => {
      const context = await create(settings);
      const routeRequests = context.route.bind(context);
      vi.spyOn(context, "route").mockImplementation((pattern, handle) =>
        routeRequests(pattern, route => {
          vi.spyOn(route, "continue").mockImplementation(() => {
            requests.push(route.request().url());
            if (route.request().resourceType() === "fetch") return route.fulfill({ status: 403, body: "PrivateResponse" });
            return route.fulfill({ contentType: "text/html", body: html });
          });
          return handle(route, route.request());
        }));
      return context;
    });
    return browser;
  });
  return { requests, browserLaunch };
}

it("renders delayed visible chat turns, excluding page chrome, tools and hidden content", async () => {
  const { requests, browserLaunch } = renderFixture(`
    <nav>Log in</nav><main><article data-turn="user"><div data-message-author-role="user">Question</div></article>
    <div data-message-author-role="tool">Tool output</div>
    <div hidden><div data-message-author-role="assistant">Other branch</div></div>
    <div aria-hidden="true"><div data-message-author-role="user">Hidden</div></div></main>
    <script>
    fetch("https://example.org/untrusted").catch(() => {});
    fetch("/write", {method:"POST"}).catch(() => {});
    setTimeout(() => document.querySelector("main").insertAdjacentHTML("beforeend",
      '<div data-message-author-role="assistant"><p>Rendered answer</p><button>Copy</button></div>'), 600)</script>`);
  expect(await readChatGPTShare(url, signal())).toEqual({
    ok: true, url, truncated: false,
    messages: [{ role: "user", text: "Question" }, { role: "assistant", text: "Rendered answer" }],
  });
  expect(requests).toEqual([url]);
  expect((await browserLaunch.mock.results[0]!.value).isConnected()).toBe(false);
});

it.each([
  ['<title>Check out this chat</title><a href="' + url + '">Check out this chat</a>', "SHARE_PREVIEW_ONLY"],
  ["<main>Please log in to view this conversation</main>", "SHARE_LOGIN_REQUIRED"],
  ["<title>Just a moment...</title><main>Verify you are human</main>", "SHARE_VERIFICATION_REQUIRED"],
  ["<main>This shared link is no longer available</main>", "SHARE_UNAVAILABLE"],
  ['<main>Unknown content</main><header>Log in</header>', "SHARE_TEXT_UNAVAILABLE"],
  ['<script>history.replaceState({}, "", "/share/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")</script><main data-message-author-role="user">Wrong share</main>', "SHARE_REDIRECTED"],
])("distinguishes a rendered page without share text: %s", async (html, code) => {
  renderFixture(html);
  expect(await readChatGPTShare(url, signal())).toMatchObject({ ok: false, code });
});

it("distinguishes an unavailable browser without leaking raw launch errors", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => pageResponse("<main>Loading</main>")));
  vi.spyOn(chromium, "launch").mockRejectedValue(new Error("private/path"));
  const result = await readChatGPTShare(url, signal());
  expect(result).toMatchObject({ ok: false, code: "SHARE_BROWSER_UNAVAILABLE" });
  expect(JSON.stringify(result)).not.toContain("private/path");
});

it("keeps the public-link response shape and tail limit when rendering newer turn markup", async () => {
  renderFixture(`<main><section data-turn="assistant">${"A".repeat(40_000)}Last</section></main>`);
  expect(await readPublicLink(url, signal())).toEqual({
    ok: true, requestedUrl: url, url, format: "chatgpt", truncated: true,
    messages: [{ role: "assistant", text: "A".repeat(35_996) + "Last" }],
  });
});

it("closes an active renderer on cancellation", async () => {
  const { requests, browserLaunch } = renderFixture("<main>Loading</main>");
  const controller = new AbortController();
  const result = readChatGPTShare(url, controller.signal);
  try {
    await vi.waitFor(() => expect(requests).toEqual([url]), { timeout: T.expect });
  } finally {
    controller.abort();
  }
  expect(await result).toMatchObject({ code: "SHARE_CANCELLED" });
  expect((await browserLaunch.mock.results[0]!.value).isConnected()).toBe(false);
});

it("reports access restrictions directly without starting a renderer", async () => {
  const launch = vi.spyOn(chromium, "launch").mockRejectedValue(new Error("unexpected launch"));
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 403, headers: { "cf-mitigated": "challenge" } }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  vi.stubGlobal("fetch", fetch);
  for (const code of ["SHARE_LOGIN_REQUIRED", "SHARE_ACCESS_DENIED", "SHARE_VERIFICATION_REQUIRED", "SHARE_RATE_LIMITED"]) {
    expect(await readChatGPTShare(url, signal())).toMatchObject({ ok: false, code });
  }
  expect(launch).not.toHaveBeenCalled();
});

it("waits for hydration even when the first paint contains only a preview", async () => {
  renderFixture(`<title>Check out this chat</title><main>Check out this chat</main>
    <script>setTimeout(() => document.querySelector("main").innerHTML =
      '<div data-message-author-role="assistant">Loaded</div>', 1250)</script>`);
  expect(await readChatGPTShare(url, signal())).toMatchObject({
    ok: true, messages: [{ role: "assistant", text: "Loaded" }],
  });
});

it("reports filtered turns and failed resources as counts without leaking page or request data", async () => {
  renderFixture(`
    <title>PrivateTitle</title><main>
      <article data-turn="assistant"><div hidden data-message-author-role="assistant">PrivateAnswer</div></article>
      <div data-message-author-role="PrivateRole">PrivateTool</div>
      <div data-message-author-role="user"><button>PrivateButton</button></div>
      <section data-turn="assistant" style="opacity:0">PrivateBranch</section>
      <p data-testid="conversation-turn-PrivateId">PrivateBody</p>
    </main>
    <script type="application/json">{"sharedConversationId":"PrivateId","current_node":"PrivateNode","mapping":{}}</script>
    <script src="https://private.example/PrivatePath?value=PrivateQuery"></script>
    <script>
      document.cookie = "PrivateCookie=PrivateValue";
      fetch("/backend-anon/share/PrivateId?key=PrivateKey");
      fetch("/PrivateWrite", {method:"POST"}).catch(() => {});
      throw new Error("PrivateException");
    </script>`);
  const result = await readPublicLink(url, signal());
  expect(result).toMatchObject({
    ok: false, code: "SHARE_TEXT_UNAVAILABLE",
    diagnostics: {
      status: 200, pageErrors: 1,
      dom: { candidates: 5, authorRoles: 3, conversationTurns: 1, articles: 1, sections: 1,
        shareRouteScripts: 1, conversationDataScripts: 1, probeFailed: 0 },
      filtered: { hidden: 1, invisible: 1, nested: 0, wrapper: 1, unsupportedRole: 1, empty: 1 },
      resources: { scripts: { blocked: 1 }, shareData: { denied: 1 }, data: { blocked: 1 } },
    },
  });
  if (!("diagnostics" in result)) throw new Error("Missing diagnostics");
  const { diagnostics } = result;
  expect(JSON.stringify(diagnostics)).not.toMatch(/private|https?:|ogimg|01234567/i);
  function assertCounts(value: unknown) {
    if (value && typeof value === "object") Object.values(value).forEach(assertCounts);
    else expect(Number.isSafeInteger(value)).toBe(true);
  }
  assertCounts(diagnostics);
});

it("distinguishes a rendered conversation outside the selector from filtered candidates", async () => {
  renderFixture(`<main><div data-turn="assistant" data-message-id="secret">
    <div class="markdown"><p>Confidential</p></div></div></main>`);
  const result = await readChatGPTShare(url, signal());
  expect(result).toMatchObject({
    ok: false, code: "SHARE_TEXT_UNAVAILABLE",
    diagnostics: {
      dom: { main: 1, turns: 1, messageIds: 1, markdown: 1, candidates: 0, mainChars: 12 },
      filtered: { hidden: 0, invisible: 0, unsupportedRole: 0, empty: 0 },
    },
  });
  expect(JSON.stringify(result)).not.toMatch(/secret|Confidential/);
});

const transcript = `<main><ol data-conversation-transcript>
  <li data-message-role="user"><h4 data-message-attribution>You</h4>
    <div data-user-message-bubble><p data-user-message-copy>Question</p></div></li>
  <li data-message-role="assistant" hidden>Hidden</li>
  <li data-message-role="tool">Tool</li>
  <li data-message-role="assistant"><div data-assistant-markdown-root>
    <p>Start<button>Cite</button></p><p>Last <b>paragraph</b></p></div>
    <div data-assistant-message-actions>Copy</div></li>
  <li data-message-role="assistant" data-conversation-recovery>Retry</li></ol>
  <li data-message-role="assistant" data-conversation-recovery>Failure</li></main>`;
const turns = [{ role: "user", text: "Question" }, { role: "assistant", text: "Start\n\nLast paragraph" }];

it("reads the server transcript without rendering, recovery placeholders or paid calls", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => pageResponse(transcript)));
  const launch = vi.spyOn(chromium, "launch").mockRejectedValue(new Error("unexpected launch"));
  const reader = vi.fn();
  expect(await readPublicLink(url, signal(), reader)).toMatchObject({ ok: true, messages: turns, truncated: false });
  expect(launch).not.toHaveBeenCalled();
  expect(reader).not.toHaveBeenCalled();
});

it("reads hydrated data-message-role turns and ignores status nodes outside the transcript", async () => {
  renderFixture(transcript);
  expect(await readChatGPTShare(url, signal())).toMatchObject({ ok: true, messages: turns });
});

it("tries Firecrawl only after native extraction fails and validates the returned conversation", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => pageResponse("<main>Loading</main>")));
  const launch = vi.spyOn(chromium, "launch").mockRejectedValue(new Error("offline"));
  const reader = vi.fn().mockResolvedValue({ url: url.split("?")[0], content: transcript });
  expect(await readPublicLink(url, signal(), reader)).toMatchObject({ ok: true, format: "chatgpt", messages: turns, truncated: false });
  expect(reader).toHaveBeenCalledTimes(1);
  expect(reader).toHaveBeenCalledWith("firecrawl", url, expect.any(AbortSignal), "rawHtml");
  expect(launch.mock.invocationCallOrder[0]).toBeLessThan(reader.mock.invocationCallOrder[0]!);
  for (const page of [{ url: url.replace(shareId, shareId.replace(/^0/, "f")), content: transcript },
    { url, content: "Check out this chat" }, { url, content: '<main data-conversation-recovery>Retry</main>' }]) {
    reader.mockResolvedValueOnce(page);
    expect(await readChatGPTShare(url, signal(), reader)).toMatchObject({ ok: false, code: "SHARE_BROWSER_UNAVAILABLE" });
  }
  reader.mockResolvedValueOnce({ url, content: transcript.replace("Start", "x".repeat(40_000)) });
  expect(await readChatGPTShare(url, signal(), reader)).toMatchObject({
    ok: true, truncated: true, messages: [{ role: "assistant", text: expect.stringMatching(/Last paragraph$/) }]
  });
  reader.mockRejectedValueOnce(new Error("upstream secret"));
  expect(JSON.stringify(await readChatGPTShare(url, signal(), reader))).not.toContain("secret");
});

it("does not send denied, redirected, mismatched or cancelled shares to a provider", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(null, {status: 403}))
    .mockResolvedValueOnce(Response.redirect("https://example.org"))
    .mockResolvedValueOnce(pageResponse(sharePage("Wrong") + transcript)));
  const reader = vi.fn();
  await readPublicLink(url, signal(), reader);
  await readChatGPTShare(url, signal(), reader);
  await readChatGPTShare(url.replace(shareId, shareId.replace(/^0/, "f")), signal(), reader);
  await readPublicLink(url, AbortSignal.abort(), reader);
  expect(reader).not.toHaveBeenCalled();
});
