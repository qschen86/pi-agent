/** 备用域名下的临时 UI 实例入口。仅持有随机能力 URL 的预览可访问，永不转发生产凭据。 */
import type { Hono } from "hono";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { UI_PREVIEW_BRIDGE } from "./ui-preview-bridge.js";
import { DEFAULT_PREFERRED_ORIGIN } from "./entry-origin.js";

interface Binding { archived?: boolean; worktree?: { path: string; removedAt?: string } }
interface PreviewRecord { stoppedAt?: string; publicPreview?: { port: number; pid: number; token: string; sessionId: string } }
export function readPreviewTarget(root: string, session: string, run: string, token: string): NonNullable<PreviewRecord["publicPreview"]> | undefined {
  try {
    if (!/^rt-[a-f0-9]{16}$/.test(session) || !/^ui-\d{8}-\d{4}-[a-z0-9]{4}$/.test(run) || !/^[a-f0-9]{64}$/.test(token)) return;
    const file = realpathSync(join(root, ".ui-refinement-runs", run, "server.json"));
    const rel = relative(realpathSync(root), file);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith("../")) return;
    const rec: PreviewRecord = JSON.parse(readFileSync(file, "utf8"));
    const p = rec.publicPreview;
    if (rec.stoppedAt || !p || p.sessionId !== session || p.token !== token || !Number.isInteger(p.port) || p.port < 1024 || p.port > 65535 || !Number.isInteger(p.pid) || p.pid < 1) return;
    process.kill(p.pid, 0);
    return p;
  } catch { return; }
}

export function mountUiPreviewProxy(app: Hono, opts: {
  binding: (id: string) => Binding | undefined; allowedHosts: Set<string>;
  enabled: () => boolean;
  /** 测试可注入实际隔离网关，生产始终按 worktree 的启动记录定位。 */
  target?: typeof readPreviewTarget;
}): void {
  app.all("/__ui-preview/*", async (c) => {
    const deny = (message = "隔离预览入口已失效") => c.text(message, 404, { "cache-control": "no-store" });
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    if (!opts.allowedHosts.has(host) || !opts.enabled()) return deny();
    const match = /^\/__ui-preview\/(rt-[a-f0-9]{16})\/(ui-\d{8}-\d{4}-[a-z0-9]{4})\/([a-f0-9]{64})\/(.*)$/.exec(new URL(c.req.url).pathname);
    if (!match) return deny();
    const [, session, run, token, path] = match;
    const b = opts.binding(session);
    // 普通用户会话同样可以主动发起 UI 验收。授权来自开启的控制能力、会话绑定的
    // worktree 和其中的随机能力记录；internal 只是会话来源标记，不能当作预览权限。
    if (!b || b.archived || !b.worktree || b.worktree.removedAt || !existsSync(b.worktree.path)) return deny();
    const target = (opts.target ?? readPreviewTarget)(b.worktree.path, session, run, token);
    if (!target) return deny();
    const prefix = `/__ui-preview/${session}/${run}/${token}/`;
    const url = new URL(c.req.url);
    // 入口代理可改写 Host，浏览器看到的源仍是备用域名。不能用内部 Host 或任意转发头生成 CSP。
    const source = `${DEFAULT_PREFERRED_ORIGIN}${prefix}`;
    // sandbox 产生 opaque origin；仅允许本能力 URL 的资源与接口，网络不能落回正式 /api。
    const headers = new Headers({ "cache-control": "no-store", "access-control-allow-origin": "null",
      "access-control-allow-methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
      "access-control-allow-headers": "content-type, x-request-id, x-idempotency-key, x-requested-with",
      "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; script-src ${source}; style-src ${source} 'unsafe-inline'; img-src ${source} data: blob:; font-src ${source} data:; media-src ${source} blob:; connect-src ${source}; base-uri ${source}; form-action 'none'; frame-ancestors 'none'; worker-src 'none'; sandbox allow-scripts`
    });
    if (c.req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (path === "__bridge.js") {
      headers.set("content-type", "text/javascript; charset=utf-8");
      return new Response(UI_PREVIEW_BRIDGE, { headers });
    }
    if (path === "sw.js" || path === "manifest.webmanifest") return deny("隔离预览不安装离线应用");
    try {
      const upstreamHeaders = new Headers({ "x-ui-preview-key": token });
      for (const name of ["content-type", "accept"]) { const value = c.req.header(name); if (value) upstreamHeaders.set(name, value); }
      const init: RequestInit & { duplex?: "half" } = { method: c.req.method, headers: upstreamHeaders, redirect: "manual", signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(60_000)]) };
      if (!["GET", "HEAD"].includes(c.req.method)) { init.body = c.req.raw.body; init.duplex = "half"; }
      const upstream = await fetch(`http://127.0.0.1:${target.port}/${path}${url.search}`, init);
      if (upstream.headers.get("x-ui-preview-key") !== token) { await upstream.body?.cancel(); return deny("隔离预览服务身份不匹配，请重新启动预览"); }
      const type = upstream.headers.get("content-type") ?? "application/octet-stream";
      headers.set("content-type", type);
      const location = upstream.headers.get("location");
      if (location) {
        if (!location.startsWith("/") || location.startsWith("//")) { await upstream.body?.cancel(); return deny("隔离预览不允许外部跳转"); }
        const next = new URL(location, "http://preview.invalid");
        headers.set("location", prefix + next.pathname.slice(1) + next.search + next.hash);
      }
      if ([204, 304].includes(upstream.status) || c.req.method === "HEAD") { await upstream.body?.cancel(); return new Response(null, { status: upstream.status, headers }); }
      if (/text\/html|text\/css/.test(type)) {
        let body = await upstream.text();
        if (/text\/html/.test(type)) {
          body = body.replace(/\b(src|href|poster|action)=(['"])\/(?!\/)/gi, `$1=$2${prefix}`);
          body = body.replace(/<head([^>]*)>/i, `<head$1><base href="${prefix}"><script src="${prefix}__bridge.js" data-prefix="${prefix}"></script>`);
        }
        body = body.replace(/url\((['"]?)\/(?!\/)/gi, `url($1${prefix}`);
        return new Response(body, { status: upstream.status, headers });
      }
      return new Response(upstream.body, { status: upstream.status, headers });
    } catch { return c.text("隔离预览服务已停止或不可连接，请重新生成对比图", 502, { "cache-control": "no-store" }); }
  });
}
