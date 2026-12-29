import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { BASELINE_THRESHOLD, diffImages } from "./design-baselines.js";
import { parseShotName, registry } from "./design-visual-review.js";
import { activeRevisionOf, grantView, readGrants, frameDigest, type ApprovedFrame } from "./design-grants.js";
export interface FidelityInput { shots: readonly string[]; routes: readonly string[]; root: string; session?: string; turnNo?: number }
type Compared = Omit<ApprovedFrame, "file" | "digest"> & { status: "same" | "different" | "missing"; ratio?: number; box?: { x: number; y: number; w: number; h: number }; reason?: string };

/** 同会话、应用、授权、路由、状态、设备和主题。像素变化只提示复核，不推断文字或数据变化是缺陷。 */
export async function compareApproved(dir: string, storeRoot: string, input: FidelityInput): Promise<string | undefined> {
  if (!input.session) return;
  const grants = readGrants(storeRoot).filter((g) => g.sessionId === input.session && g.status === "active");
  if (!grants.length) return;
  const ids = registry(input.root).map((a) => a.appId);
  const notes: string[] = [];
  for (const g of grants) {
    const revision = activeRevisionOf(storeRoot, g.appId);
    const valid = grantView(g, revision).valid;
    const routes = input.routes.flatMap((r) => r.startsWith(g.appId + ":") ? [r.slice(g.appId.length + 1)] : g.appId === "heji-web" && r.startsWith("/") ? [r] : []);
    if (!routes.length) continue;
    const shots = input.shots.map((file) => parseShotName(file, ids, routes)).filter((s) => s?.appId === g.appId && routes.includes(s.route));
    const items: Compared[] = [];
    for (const { file, digest: stamp, ...frame } of g.frames ?? []) {
      const mark = (reason: string) => items.push({ ...frame, status: "missing", reason });
      if (!valid) { mark("合同已换版"); continue; }
      if (!frame.route) { mark("稿件未绑定页面"); continue; }
      if (!file || !stamp) { mark("确认稿缺图"); continue; }
      const match = shots.filter((s) => s && s.route === frame.route && s.state === frame.state && s.viewport === frame.viewport && s.theme === frame.theme);
      if (match.length !== 1 || !match[0]) { mark("没有唯一的同条件实现图"); continue; }
      const ref = join(dir, file);
      try {
        if (frameDigest(ref) !== stamp) { mark("确认图已换版"); continue; }
        const d = await diffImages(ref, match[0].file);
        if (d.sizeChanged) { mark("视口尺寸不同"); continue; }
        items.push({ ...frame, status: d.ratio > BASELINE_THRESHOLD ? "different" : "same", ratio: d.ratio, ...(d.box ? { box: d.box } : {}) });
      } catch { mark("截图已清理或无法读取"); }
    }
    const changed = items.filter((i) => i.status === "different"), missing = items.filter((i) => i.status === "missing");
    const detail = changed[0] ?? missing[0];
    const where = detail ? `，${detail.screen} ${detail.viewport}/${detail.theme}/${detail.state} ${detail.reason ?? `像素差异 ${((detail.ratio ?? 0) * 100).toFixed(2)}%`}` : "";
    notes.push(`${g.appId} 方案 ${g.direction} · ${items.length ? `${items.length - changed.length - missing.length}/${items.length} 张与确认稿一致，${changed.length} 张差异待复核，${missing.length} 张未比对${where}` : "没有可对照的确认图"}`);
    const report = join(dir, "fidelity.jsonl");
    mkdirSync(dirname(report), { recursive: true });
    appendFileSync(report, JSON.stringify({ at: new Date().toISOString(), grant: g.id, session: input.session, turnNo: input.turnNo, appId: g.appId,
      runId: g.runId, direction: g.direction, fingerprint: g.candidateFingerprint, revision, valid, items }) + "\n");
  }
  return notes.length ? notes.join("；") : undefined;
}
