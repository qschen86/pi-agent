import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Page, type Request } from "playwright";

export type ShareMessage = { role: "user" | "assistant"; text: string };
type ShareFailure = { ok: false; code: string; error: string; diagnostics?: RenderDiagnostics };

// Only host-defined keys and numeric counters may enter failure receipts. Page
// text, arbitrary attributes, resource URLs, headers and exceptions stay out.
const selectors = {
  main: "main,[role=main]", articles: "article", sections: "section", paragraphs: "p",
  messageRoles: "[data-message-role]", transcripts: "[data-conversation-transcript]", turns: "[data-turn]", authorRoles: "[data-message-author-role]", messageIds: "[data-message-id]",
  conversationTurns: '[data-testid^="conversation-turn-"]', markdown: ".markdown,.prose",
  dialogs: 'dialog,[role="dialog"]', alerts: '[role="alert"]', frames: "iframe",
  externalScripts: "script[src]", modules: 'script[type="module"]', loaders: '[aria-busy="true"],[role="progressbar"]',
  challenge: '#challenge-form,#challenge-running,script[src*="/cdn-cgi/challenge-platform/"]',
};
const filterKeys = ["hidden", "invisible", "nested", "wrapper", "unsupportedRole", "empty"] as const;
const domKeys = [...Object.keys(selectors), "candidates", "bodyChars", "mainChars", "ready", "previewMeta",
  "previewText", "loadError", "loginPrompt", "shareNotice", "routerStream", "probeFailed",
  "appError", "networkError", "accessDenied", "requiresJS", "cookiePrompt", "notFound",
  "shareRouteScripts", "conversationDataScripts"];

function counts(keys: readonly string[], values: Record<string, unknown>) {
  return Object.fromEntries(keys.map(key => {
    const n = values[key];
    return [key, typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0];
  }));
}

function resourceCounts() {
  return { pending: 0, loaded: 0, blocked: 0, denied: 0, missing: 0, limited: 0, httpError: 0, failed: 0 };
}

function observeRender(page: Page) {
  const resources = {
    scripts: resourceCounts(), styles: resourceCounts(), shareData: resourceCounts(),
    data: resourceCounts(), other: resourceCounts(),
  };
  const diagnostics = { status: 0, pageErrors: 0, moduleErrors: 0, redirectsBlocked: 0, resources };
  const pending = new WeakMap<Request, ReturnType<typeof resourceCounts>>();
  page.on("pageerror", error => {
    diagnostics.pageErrors++;
    if (/dynamically imported module|loading chunk|module script|chunkloaderror/i.test(error.message)) diagnostics.moduleErrors++;
  });
  page.on("request", request => {
    const type = request.resourceType();
    if (type === "document") return;
    let bucket = resources.other;
    if (type === "script") bucket = resources.scripts;
    if (type === "stylesheet") bucket = resources.styles;
    if (type === "xhr" || type === "fetch") {
      const target = URL.parse(request.url());
      bucket = target?.origin === "https://chatgpt.com" && /^\/backend-(?:anon|api)\/share\//.test(target.pathname)
        ? resources.shareData : resources.data;
    }
    bucket.pending++;
    pending.set(request, bucket);
  });
  function finish(request: Request, key: Exclude<keyof ReturnType<typeof resourceCounts>, "pending">) {
    const bucket = pending.get(request);
    if (!bucket) return;
    pending.delete(request);
    bucket.pending--;
    bucket[key]++;
  }
  page.on("requestfailed", request => finish(request, "failed"));
  page.on("response", response => {
    const status = response.status();
    if (status >= 400) finish(response.request(), status === 401 || status === 403 ? "denied"
      : status === 404 || status === 410 ? "missing" : status === 429 ? "limited" : "httpError");
  });
  page.on("requestfinished", request => finish(request, "loaded"));
  return { diagnostics, blocked: (request: Request) => finish(request, "blocked") };
}

type RenderDiagnostics = ReturnType<typeof observeRender>["diagnostics"] & {
  dom?: Record<string, number>;
  filtered?: Record<string, number>;
  firstCandidates?: number;
  initialBodyChars?: number;
  elapsedMs?: number;
};

export function failure(code: string, error: string): ShareFailure {
  return { ok: false, code, error };
}

export function httpFailure(status: number, mitigation?: string | null): ShareFailure {
  if (mitigation === "challenge") return verificationRequired();
  if (status === 404 || status === 410) return failure("SHARE_UNAVAILABLE", "ChatGPT 返回分享不存在或已不可用。");
  if (status === 401) return failure("SHARE_LOGIN_REQUIRED", "ChatGPT 要求登录后才能读取分享。");
  if (status === 403) return failure("SHARE_ACCESS_DENIED", "ChatGPT 拒绝了本次读取（HTTP 403）。");
  if (status === 429) return failure("SHARE_RATE_LIMITED", "ChatGPT 暂时限制了请求频率，请稍后再试。");
  if (status >= 300 && status < 400) return failure("SHARE_REDIRECTED", "ChatGPT 将分享链接重定向，未返回原分享对话。");
  return failure("SHARE_HTTP_ERROR", `ChatGPT 未返回对话（HTTP ${status}）。`);
}

function verificationRequired() {
  return failure("SHARE_VERIFICATION_REQUIRED", "ChatGPT 显示人机验证页，未取得对话。");
}

function missingText(title: string, body: string, preview: boolean): ShareFailure {
  const sample = title + "\n" + body;
  if (/verify (?:that )?you are human|just a moment\.\.\.|checking your browser|人机验证|验证您是人类/i.test(sample))
    return verificationRequired();
  if (/shared (?:link|conversation) (?:is )?(?:no longer available|not found|has been deleted)|conversation not found|分享(?:链接|对话).{0,6}(?:不存在|失效|已删除)/i.test(sample))
    return httpFailure(404);
  if (/^(?:log in|sign in|登录)(?:\s*[-|]|$)/i.test(title) || /(?:log|sign) in to (?:view|access|continue)|登录后(?:才能|查看)|请先登录/i.test(body))
    return httpFailure(401);
  if (/^check out this chat[.!]?$/i.test(body) || (!body && (preview || /check out this chat/i.test(title))))
    return failure("SHARE_PREVIEW_ONLY", "ChatGPT 只显示分享预览，没有可读的对话正文。");
  return failure("SHARE_TEXT_UNAVAILABLE", "浏览器已打开分享页，但未识别到可见的对话消息。");
}

async function readTurns(page: Page, url: URL, signal: AbortSignal, maxLength: number, diagnostics: RenderDiagnostics): Promise<ShareMessage[] | ShareFailure> {
  const initial = await page.evaluate(() => {
    const { document, CSSStyleSheet } = globalThis as any;
    const initialBodyChars = document.body.innerText.trim().length;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('button,[role="button"],[aria-hidden="true"],[hidden],[inert],.sr-only,[data-message-attribution],[data-message-actions],[data-assistant-message-actions],[data-conversation-recovery] { display:none!important }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return { initialBodyChars };
  });
  diagnostics.initialBodyChars = counts(["initialBodyChars"], initial).initialBodyChars;
  const started = Date.now();
  const deadline = started + 4_000;
  let previous = "";
  let stableSince = 0;
  for (;;) {
    signal.throwIfAborted();
    const snapshot = await page.evaluate(limit => {
      const { document, location } = globalThis as any;
      const messages: ShareMessage[] = [];
      const filtered = { hidden: 0, invisible: 0, nested: 0, wrapper: 0, unsupportedRole: 0, empty: 0 };
      // Keep one extra character so the common tail formatter can detect truncation.
      let remaining = limit + 1;
      const rows = "[data-conversation-transcript] > [data-message-role]";
      const selector = rows + ",[data-message-author-role],article[data-turn],section[data-turn]";
      let pending = false;
      const nodes = document.querySelectorAll(selector);
      for (let i = nodes.length - 1; i >= 0 && remaining > 0; i--) {
        const node = nodes[i];
        if (node.closest('[hidden],[aria-hidden="true"],[inert],[data-conversation-recovery],nav,aside,header,footer')) { filtered.hidden++; continue; }
        if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) { filtered.invisible++; continue; }
        if (node.parentElement?.closest(rows + ",[data-message-author-role]")) { filtered.nested++; continue; }
        if (!node.matches(rows) && !node.dataset.messageAuthorRole && node.querySelector(rows + ",[data-message-author-role]")) { filtered.wrapper++; continue; }
        const role = node.matches(rows) ? node.dataset.messageRole : node.dataset.messageAuthorRole ?? node.dataset.turn;
        if (role !== "user" && role !== "assistant") { filtered.unsupportedRole++; continue; }
        const content = node.querySelector(role === "user" ? "[data-user-message-bubble]" : "[data-assistant-markdown-root]") ?? node;
        if (!content.checkVisibility({ opacityProperty: true, visibilityProperty: true })) { filtered.invisible++; continue; }
        const text: string = content.innerText.trim().slice(-remaining);
        if (node.matches(rows) && (!text || node.querySelector('[aria-busy="true"]'))) pending = true;
        if (text) messages.push({ role, text });
        else filtered.empty++;
        remaining -= text.length;
      }
      return {
        href: location.href, messages: pending ? [] : messages.reverse(), candidates: nodes.length, filtered,
        title: document.title.slice(0, 250),
        body: messages.length ? "" : document.body.innerText.trim().slice(0, 2000),
        preview: !!document.querySelector('meta[property="og:description"]'),
      };
    }, maxLength);
    const current = new URL(snapshot.href);
    if (current.origin !== url.origin || current.pathname !== url.pathname) return httpFailure(302);
    diagnostics.firstCandidates ??= counts(["candidates"], snapshot).candidates;
    const now = Date.now();
    if (snapshot.messages.length) {
      // Hydration can add later turns after the first message becomes visible.
      const key = JSON.stringify(snapshot.messages);
      if (key !== previous) { previous = key; stableSince = now; }
      const settleMs = snapshot.messages.at(-1)?.role === "user" ? 1_500 : 450;
      if (now - stableSince >= settleMs || now >= deadline) return snapshot.messages;
    } else {
      previous = "";
      const reason = missingText(snapshot.title, snapshot.body, snapshot.preview);
      // A link preview may be the first paint of a page that is still hydrating.
      const terminal = ["SHARE_UNAVAILABLE", "SHARE_VERIFICATION_REQUIRED", "SHARE_LOGIN_REQUIRED"].includes(reason.code);
      if (now >= deadline || (terminal && now - started >= 750)) {
        diagnostics.elapsedMs = now - started;
        diagnostics.filtered = counts(filterKeys, snapshot.filtered);
        // Collect the extra structural probes only on a failed read.
        const structure = await page.evaluate(probes => {
          const { document } = globalThis as any;
          const values: Record<string, number> = {};
          for (const [key, selector] of Object.entries(probes)) values[key] = document.querySelectorAll(selector).length;
          const body = document.body.innerText.trim();
          values.bodyChars = body.length;
          values.mainChars = document.querySelector("main,[role=main]")?.innerText.trim().length ?? 0;
          values.ready = Number(document.readyState === "complete");
          values.routerStream = values.shareRouteScripts = values.conversationDataScripts = 0;
          for (const script of document.scripts) {
            const source: string = script.text;
            if (source.includes("__reactRouterContext.streamController")) values.routerStream++;
            if (source.includes("sharedConversationId")) values.shareRouteScripts++;
            if (source.includes("current_node") && source.includes("mapping")) values.conversationDataScripts++;
          }
          return values;
        }, selectors).catch(() => ({ probeFailed: 1 }));
        const sample = snapshot.title + "\n" + snapshot.body;
        diagnostics.dom = counts(domKeys, {
          ...structure, candidates: snapshot.candidates, previewMeta: Number(snapshot.preview),
          previewText: Number(/check out this chat/i.test(snapshot.body)),
          loadError: Number(/(?:unable|failed) to load|could(?: not|n.t) load|error loading|无法加载|加载失败/i.test(sample)),
          appError: Number(/application error|something went wrong|unexpected error|client.side exception|出错了/i.test(sample)),
          networkError: Number(/network error|connection (?:error|failed)|check your (?:internet|connection)|网络错误/i.test(sample)),
          accessDenied: Number(/access denied|you have been blocked|permission denied|拒绝访问|无权访问/i.test(sample)),
          notFound: Number(/not found|does not exist|no longer available|未找到|不存在/i.test(sample)),
          requiresJS: Number(/enable javascript|javascript (?:is )?(?:required|disabled)|启用 javascript/i.test(sample)),
          cookiePrompt: Number(/accept (?:all )?cookies|cookie preferences|cookie settings|接受所有 Cookie/i.test(snapshot.body)),
          loginPrompt: Number(/log in|sign in|登录/i.test(snapshot.body)),
          shareNotice: Number(/copy of a conversation|shared conversation|对话副本|分享的对话/i.test(snapshot.body)),
        });
        return reason;
      }
    }
    await delay(150, undefined, { signal });
  }
}

// A disposable browser has no access to the acceptance page or its cookies.
export async function renderShare(url: URL, signal: AbortSignal, maxLength: number): Promise<ShareMessage[] | ShareFailure> {
  signal.throwIfAborted();
  const browser = await chromium.launch({ headless: true, timeout: 4_000 }).catch(() => undefined);
  if (!browser) return failure("SHARE_BROWSER_UNAVAILABLE", "平台未能启动浏览器，无法渲染 ChatGPT 分享页。");
  const close = () => browser.close().catch(() => undefined);
  signal.addEventListener("abort", close, { once: true });
  let blockedNavigation = false;
  let observed: RenderDiagnostics | undefined;
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
    const page = await context.newPage();
    const { diagnostics, blocked } = observeRender(page);
    observed = diagnostics;
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", route => {
      const request = route.request();
      const target = new URL(request.url());
      const reject = () => { blocked(request); return route.abort(); };
      if (request.method() !== "GET" || target.username || target.password || request.serviceWorker()) return reject();
      if (request.isNavigationRequest()) {
        // A popup's initial navigation may not yet have a frame.
        try { if (request.frame() !== page.mainFrame()) return route.abort(); }
        catch { return route.abort(); }
        if (target.href !== url.href) {
          blockedNavigation = true;
          return route.abort();
        }
      } else {
        const type = request.resourceType();
        const asset = type === "script" || type === "stylesheet";
        const allowedAsset = asset && (target.origin === url.origin || target.origin === "https://cdn.oaistatic.com");
        const allowedData = target.origin === url.origin && (type === "xhr" || type === "fetch");
        if (!allowedAsset && !allowedData) return reject();
      }
      return route.continue();
    });
    // Playwright's route handler only sees the first request in a redirect chain.
    // Stop 3xx responses before Chromium follows Location, including for assets.
    const cdp = await context.newCDPSession(page);
    cdp.on("Fetch.requestPaused", event => {
      const { requestId, responseStatusCode: status = 0 } = event;
      if (status >= 300 && status < 400 && status !== 304) {
        diagnostics.redirectsBlocked++;
        if (event.resourceType === "Document") blockedNavigation = true;
        void cdp.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => {});
      } else {
        void cdp.send("Fetch.continueRequest", { requestId }).catch(() => {});
      }
    });
    await cdp.send("Fetch.enable", { patterns: [{ requestStage: "Response" }] });
    const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 8_000 });
    if (!response) return httpFailure(302);
    diagnostics.status = response.status();
    if (!response.ok()) return { ...httpFailure(response.status(), response.headers()["cf-mitigated"]), diagnostics };
    const result = await readTurns(page, url, signal, maxLength, diagnostics);
    if (blockedNavigation) return { ...httpFailure(302), diagnostics };
    return Array.isArray(result) ? result : { ...result, diagnostics };
  } catch (error) {
    const reason = blockedNavigation ? httpFailure(302)
      : error instanceof Error && error.name === "TimeoutError" ? failure("SHARE_TIMEOUT", "浏览器加载 ChatGPT 分享页超时。")
      : failure("SHARE_RENDER_FAILED", "浏览器未能加载或渲染 ChatGPT 分享页。");
    return { ...reason, diagnostics: observed };
  } finally {
    signal.removeEventListener("abort", close);
    await close();
  }
}
