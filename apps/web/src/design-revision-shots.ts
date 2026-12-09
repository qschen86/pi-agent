import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Context, Hono } from "hono";

/**
 * 设计合同每一版的页面效果图（WP8 效果对照）宿主侧：
 *   - 起草 / 编辑 / 逐条接受出新版本后，后台排队截这一版的页面（手机 / 电脑 × 浅色 / 夜间）；
 *   - 老版本可以在页面上手动补截，但只截得到「和当前代码一致」的源码版，或用 token 覆盖预览的目标稿；
 *   - 图存在宿主诊断目录（不进工作区、不进合同存档，合同摘要不受影响）。
 * 同一时间只截一个（演示预览要起服务），其余排队。截不成如实记原因。
 */

const HOST_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SHOTS_LIB = "scripts/lib/design-contract-preview.mjs";
const APP_RE = /^[a-z][a-z0-9-]{1,39}$/;
const REV_RE = /^r\d{4,}$/;

export interface ShotTarget { appId: string; route: string; themes?: string[]; requiredAssets: string[]; injectCss?: { light?: string; dark?: string } }
interface PolishRunner { runPolish(opts: { root: string; routes: string[]; targets: ShotTarget[]; out?: string; timeoutMs?: number; hostRoot?: string }): Promise<{ status: "ok" | "skipped"; reason?: string; shots: string[]; coverage?: Array<{ status?: string; reason?: string }> }> }
interface ShotPlan { mode?: "source" | "preview"; route?: string; themes?: string[]; digest?: string; injectCss?: { light?: string; dark?: string }; blocked?: string }
interface ShotsLib { shotPlan(input: { repoRoot: string; storeRoot: string; appId: string; revision: string }): ShotPlan; SHOT_COMBOS: Array<[string, string]>; shotNameOf(viewport: string, theme: string): string; SHOT_NAMES: string[] }

export interface RevisionShotMeta {
  state: "queued" | "running" | "done" | "failed";
  mode?: "source" | "preview";
  at: string;
  digest?: string;
  route?: string;
  shots: string[];
  reason?: string;
  trigger: "draft" | "manual";
}

export class RevisionShots {
  private chain: Promise<void> = Promise.resolve();
  private live = new Map<string, RevisionShotMeta>();
  constructor(private readonly opts: { root: string; storeRoot: string; dir: string; hostRoot?: string; runner?: () => Promise<PolishRunner>; lib?: () => Promise<ShotsLib> }) {}

  private key(appId: string, revision: string) { return `${appId}/${revision}`; }
  private metaFile(appId: string, revision: string) { return join(this.opts.dir, appId, revision, "meta.json"); }
  private async lib(): Promise<ShotsLib> {
    return this.opts.lib ? this.opts.lib() : import(pathToFileURL(join(this.opts.root, SHOTS_LIB)).href) as Promise<ShotsLib>;
  }
  private write(appId: string, revision: string, meta: RevisionShotMeta) {
    const file = this.metaFile(appId, revision);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(meta, null, 2) + "\n");
    renameSync(tmp, file);
  }

  /** 某个应用所有已知版本的截图状态。磁盘上停在排队 / 进行中、内存里却没有的，是服务重启打断的，按失败报。 */
  list(appId: string, revisions: readonly string[]): Record<string, RevisionShotMeta> {
    const out: Record<string, RevisionShotMeta> = {};
    if (!APP_RE.test(appId)) return out;
    for (const revision of revisions) {
      if (!REV_RE.test(revision)) continue;
      const live = this.live.get(this.key(appId, revision));
      if (live) { out[revision] = { ...live, shots: [...live.shots] }; continue; }
      const file = this.metaFile(appId, revision);
      if (!existsSync(file)) continue;
      try {
        const meta = JSON.parse(readFileSync(file, "utf8")) as RevisionShotMeta;
        out[revision] = meta.state === "queued" || meta.state === "running" ? { ...meta, state: "failed", reason: "截图被打断（服务重启），可以重新截" } : meta;
      } catch { /* 坏文件当没有 */ }
    }
    return out;
  }

  /** 截图文件路径；名字只认 4 个固定名，防止路径拼接。 */
  shotFile(appId: string, revision: string, name: string): string | undefined {
    if (!APP_RE.test(appId) || !REV_RE.test(revision) || !/^(phone|pc)-(light|dark)\.png$/.test(name)) return undefined;
    const file = join(this.opts.dir, appId, revision, name);
    return existsSync(file) ? file : undefined;
  }

  /** 排队截一版。先算计划：截不了直接返回原因（不排队）。 */
  async request(appId: string, revision: string, trigger: RevisionShotMeta["trigger"]): Promise<{ ok: true; meta: RevisionShotMeta } | { ok: false; status: 400 | 409; error: string }> {
    if (!APP_RE.test(appId) || !REV_RE.test(revision)) return { ok: false, status: 400, error: "应用或版本号不合法" };
    const current = this.live.get(this.key(appId, revision));
    if (current && (current.state === "queued" || current.state === "running")) return { ok: true, meta: { ...current } };
    let plan: ShotPlan;
    try { plan = (await this.lib()).shotPlan({ repoRoot: this.opts.root, storeRoot: this.opts.storeRoot, appId, revision }); }
    catch (e) { return { ok: false, status: 400, error: (e as Error).message.slice(0, 200) }; }
    if (plan.blocked) {
      const meta: RevisionShotMeta = { state: "failed", at: new Date().toISOString(), shots: [], reason: plan.blocked, trigger };
      if (trigger === "draft") this.write(appId, revision, meta);
      return { ok: false, status: 409, error: plan.blocked };
    }
    const meta: RevisionShotMeta = { state: "queued", mode: plan.mode, at: new Date().toISOString(), digest: plan.digest, route: plan.route, shots: [], trigger };
    this.live.set(this.key(appId, revision), meta);
    this.write(appId, revision, meta);
    this.chain = this.chain.then(() => this.capture(appId, revision, plan, meta)).catch(() => {});
    return { ok: true, meta: { ...meta } };
  }

  /** 等排队里的截图都做完（测试与优雅退出用）。 */
  idle(): Promise<void> { return this.chain; }

  private async capture(appId: string, revision: string, plan: ShotPlan, meta: RevisionShotMeta): Promise<void> {
    meta.state = "running";
    this.write(appId, revision, meta);
    const out = join(this.opts.dir, appId, revision, "_raw");
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    try {
      const hostRoot = this.opts.hostRoot ?? HOST_ROOT;
      const runner = this.opts.runner ? await this.opts.runner() : await import(pathToFileURL(join(hostRoot, "scripts/design-polish.mjs")).href) as PolishRunner;
      const lib = await this.lib();
      const route = plan.route ?? "/";
      const target: ShotTarget = { appId, route, requiredAssets: [], ...(plan.themes ? { themes: plan.themes } : {}), ...(plan.injectCss ? { injectCss: plan.injectCss } : {}) };
      const run = await runner.runPolish({ root: this.opts.root, routes: [appId === "heji-web" ? route : `${appId}:${route}`], targets: [target], out, timeoutMs: 180_000, hostRoot });
      const shots: string[] = [];
      for (const [viewport, theme] of lib.SHOT_COMBOS) {
        const raw = run.shots.find((f) => f.endsWith(`-${viewport}-${theme}-initial.png`));
        if (!raw) continue;
        const name = lib.shotNameOf(viewport, theme);
        copyFileSync(raw, join(this.opts.dir, appId, revision, name));
        shots.push(name);
      }
      if (!shots.length) {
        meta.state = "failed";
        meta.reason = (run.reason ?? run.coverage?.find((c) => c.reason)?.reason ?? "没截到图（页面打不开或预览没起来）").slice(0, 200);
      } else {
        meta.state = "done";
        meta.shots = shots;
      }
    } catch (e) {
      meta.state = "failed";
      meta.reason = String((e as Error)?.message ?? e).slice(0, 200);
    } finally {
      rmSync(out, { recursive: true, force: true });
      meta.at = new Date().toISOString();
      this.write(appId, revision, meta);
      this.live.delete(this.key(appId, revision));
    }
  }
}

/** 设计合同效果图接口：状态列表 + 手动补截 + 取图。权限同设计合同。 */
export function mountRevisionShots(app: Hono, allowed: (c: Context) => boolean, shots: RevisionShots | null, revisionsOf: (appId: string) => Promise<string[]>) {
  const guard = (c: Context) => {
    c.header("Cache-Control", "private, no-store");
    return allowed(c) ? null : c.json({ error: "需要平台控制权限才能查看或修改设计合同", code: "RT_FORBIDDEN" }, 403);
  };
  app.get("/api/design-harness/contract-shots/:appId", async (c) => {
    const denied = guard(c); if (denied) return denied;
    if (!shots) return c.json({ available: false, reason: "宿主没有诊断目录，效果图不可用", shots: {} });
    const appId = c.req.param("appId");
    let revisions: string[] = [];
    try { revisions = await revisionsOf(appId); } catch { revisions = []; }
    return c.json({ available: true, shots: shots.list(appId, revisions) });
  });
  app.post("/api/design-harness/contract-shots/:appId/:revision", async (c) => {
    const denied = guard(c); if (denied) return denied;
    if (!shots) return c.json({ error: "效果图不可用", code: "unavailable" }, 503);
    const r = await shots.request(c.req.param("appId"), c.req.param("revision"), "manual");
    return r.ok ? c.json({ ok: true, meta: r.meta }) : c.json({ error: r.error, code: "contract-shots" }, r.status);
  });
  app.get("/api/design-harness/contract-shots/:appId/:revision/:name", (c) => {
    const denied = guard(c); if (denied) return denied;
    const file = shots?.shotFile(c.req.param("appId"), c.req.param("revision"), c.req.param("name"));
    if (!file) return c.json({ error: "截图不存在", code: "NOT_FOUND" }, 404);
    c.header("Content-Type", "image/png");
    c.header("Cache-Control", "private, max-age=86400");
    return c.body(readFileSync(file));
  });
}
