/** 截图验收只使用已经导入的冻结文件。传给模型的是图片字节，不是原始路径。 */
import { createHash } from "node:crypto";
import { redlineFiles } from "./autonomy.js";
import { TEST_FILE_PATTERN, type UiReviewBatch } from "./policy.js";
import type { SessionOutcome } from "./service.js";
import type { Finding } from "./store.js";
import { readUiPreviewImage, requireUiCoverage, type UiComparison } from "./ui-preview.js";

const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const sceneKey = (p: UiComparison) => JSON.stringify([p.route, p.viewport, p.theme, p.state]);

/** index.html 只能额外改已引用资源的版本号，不能借更新资源夹带别的变动。 */
export function onlyAssetVersionsChanged(before: string | null, after: string | null): boolean {
  const strip = (s: string) => s.replace(/((?:src|href)="\/[^"?]+\?v=)[a-f0-9]{12}"/g, '$1"');
  return !!before && !!after && before !== after && strip(before) === strip(after);
}

export function uiPlanKey(f: Finding): string {
  const p = f.uiPreview;
  return digest([f.id, f.uiContext, f.plan, p?.attempt, p?.sessionId, p?.summary, p?.fixture, p?.comparisons]);
}

/** 授权只跟随同一份方案、验收、提交和变更文件。补图或重开会话会使旧票失效。 */
export function uiReviewKey(f: Finding, out: SessionOutcome): string {
  const a = f.uiAcceptance;
  return digest([uiPlanKey(f), a?.attempt, a?.sessionId, a?.fixSessionId, a?.baseCommit, a?.head,
    a?.summary, a?.fixture, a?.comparisons, out.baseCommit, out.head, out.files, !!out.assetVersionOnly]);
}

export function uiScopeError(f: Finding, out: SessionOutcome): string | undefined {
  const files = out.files ?? [];
  const allowed = f.uiContext?.files ?? [];
  if (!files.length || !allowed.length || !files.some(file => allowed.includes(file))) return "无法核实修复涉及的方案文件";
  const beyond = files.filter(file => !allowed.includes(file) && !TEST_FILE_PATTERN.test(file)
    && !(file === "apps/web/public/index.html" && out.assetVersionOnly));
  if (redlineFiles(files).length || beyond.length) return "实际改动超出批准范围或触及安全红线";
  if (f.autonomy?.approvedPlanKey && f.autonomy.approvedPlanKey !== uiPlanKey(f)) return "已批准的方案或预览证据发生变化";
}

interface MatchedScene { preview: number; actual: number; scene: UiReviewBatch["scenes"][number] }

export function matchUiScenes(f: Finding): MatchedScene[] {
  const p = f.uiPreview, a = f.uiAcceptance;
  if (!f.uiContext?.sourceCommit || !f.plan || p?.status !== "ready" || a?.status !== "ready" ||
      !p.summary || !a.summary || !p.fixture || !a.fixture || !p.comparisons?.length ||
      p.comparisons.length !== a.comparisons?.length) throw new Error("批准预览或实际验收证据不全");
  requireUiCoverage(f.uiContext.route, p.comparisons);
  const receipts = new Set<string>();
  const seen = new Set<string>();
  const actual = new Map(a.comparisons.map((c, i) => [sceneKey(c), i]));
  return p.comparisons.map((c, i) => {
    const { route, viewport, theme, state } = c;
    const key = sceneKey(c), j = actual.get(key);
    if (seen.has(key) || j === undefined) throw new Error("方案和实改的页面、视口、主题或交互状态不匹配");
    seen.add(key);
    for (const pair of [c, a.comparisons![j]!]) for (const shot of [pair.before, pair.after]) {
      const receipt = shot?.receiptId?.trim();
      if (!receipt || receipts.has(receipt)) throw new Error("预览和实际验收的截图回执缺失或重复");
      receipts.add(receipt);
    }
    return { preview: i, actual: j, scene: { route, viewport, theme, state } };
  });
}

/** 每批最多两组，每组按批准前后、实际前后固定顺序送审。逐张完整解码，不改写原图。 */
export async function uiReviewBatch(dir: string, f: Finding, rows: MatchedScene[]): Promise<UiReviewBatch> {
  const { default: sharp } = await import("sharp");
  const images: UiReviewBatch["images"] = [];
  for (const row of rows) {
    for (const kind of ["preview", "acceptance"] as const) {
      const [evidence, index] = kind === "preview" ? [f.uiPreview!, row.preview] : [f.uiAcceptance!, row.actual];
      for (const phase of ["before", "after"] as const) {
        const bytes = readUiPreviewImage(dir, f.id, evidence, index, phase, kind);
        if (!bytes) throw new Error("冻结截图缺失或哈希不匹配");
        const { info } = await sharp(bytes, { limitInputPixels: 1600 * 900, failOn: "warning" }).raw().toBuffer({ resolveWithObject: true });
        if (`${info.width}x${info.height}` !== row.scene.viewport) throw new Error("截图尺寸与登记视口不一致");
        images.push({ mediaType: "image/png", bytes });
      }
    }
  }
  return { scenes: rows.map(r => r.scene), images };
}
