/** UI 方案的隔离预览交付契约。截图原路径与回执保留，审核只读取冻结后的图片。 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export interface UiContext { route: string; sourceCommit: string; files: string[] }
export interface UiCapture {
  path: string;
  receiptId: string;
  sha256: string;
}
export interface UiComparison {
  route: string;
  viewport: string;
  theme: "light" | "dark";
  state: string;
  before: UiCapture;
  after: UiCapture;
}
export interface UiPreview {
  status: "generating" | "pending" | "ready";
  attempt: number;
  sessionId?: string;
  startedAt: string;
  pausedMs?: number;
  waitingForDescription?: boolean;
  correction?: { fields: string[]; fingerprint: string };
  error?: string;
  /** 因额度 / 服务问题中断、自动重做时不再使用的运行时 */
  excludeRuntimes?: string[];
  /** 对比图没生成出来后平台已经自动补做几次（每条结论一共 1 次，人点「重新生成」不重置） */
  autoRetries?: number;
  /** 只在自动补做的那一次上有：补做前那次失败的原因（页面据此说清「第一次为什么没出来，正在补做」） */
  lastError?: string;
  summary?: string;
  fixture?: string;
  comparisons?: UiComparison[];
}
export interface UiAcceptance extends UiPreview { baseCommit: string; head: string; fixSessionId: string }
export const acceptanceDir = (root: string, id: string) => join(root, ".self-heal-acceptance", id);
export const previewRun = (id: string, attempt: number, startedAt: string) => `ui-${startedAt.slice(0, 10).replaceAll("-", "")}-${startedAt.slice(11, 16).replace(":", "")}-${createHash("sha256").update(`${id}:${attempt}`).digest("hex").slice(0, 4)}`;
export const previewDir = (root: string, id: string, attempt: number, startedAt: string) => join(root, ".ui-refinement-runs", previewRun(id, attempt, startedAt));

/** 已归档、worktree 已回收时仍能用本轮持久化摘要解释失败，不借用旧轮次。 */
export function uiSessionFailureSummary(binding: { turns: Array<{ turnNo: number }>; turnSummaries?: Record<string, { turnNo?: number; headline: string; at: string }> }): string | undefined {
  const turn = binding.turns.at(-1)?.turnNo;
  if (turn === undefined) return;
  const latest = Object.values(binding.turnSummaries ?? {}).filter(s => s.turnNo === turn)
    .sort((a, b) => b.at.localeCompare(a.at))[0];
  return latest && /^(?:预览|验收)失败[:：]/.test(latest.headline) ? latest.headline.slice(0, 300) : undefined;
}

/** 区分元数据、会话与磁盘目录缺失，不能把缺上下文误报成目录不存在。 */
export function importFindingUiEvidence(opts: {
  finding: { id: string; uiContext?: UiContext; uiPreview?: UiPreview; uiAcceptance?: UiAcceptance };
  kind: "preview" | "acceptance";
  binding: (id: string) => { worktree?: { path: string; removedAt?: string } } | undefined;
  storageDir: string;
}): Pick<UiPreview, "summary" | "fixture" | "comparisons"> {
  const { finding: f, kind } = opts;
  const label = kind === "acceptance" ? "实际修复验收" : "隔离预览";
  const evidence = kind === "acceptance" ? f.uiAcceptance : f.uiPreview;
  if (!evidence) throw new Error(`${label}记录不存在`);
  if (!f.uiContext) throw new Error("缺少原始 UI 巡检上下文，无法核实页面与来源版本");
  if (!evidence.sessionId) throw new Error(`${label}会话关联缺失`);
  const b = opts.binding(evidence.sessionId);
  if (!b) throw new Error(`${label}会话不存在`);
  if (!b.worktree) throw new Error(`${label}会话没有隔离 worktree 记录`);
  if (b.worktree.removedAt) throw new Error(`${label} worktree 已清理`);
  if (!existsSync(b.worktree.path)) throw new Error(`${label} worktree 目录不存在`);
  return importUiPreview({ root: b.worktree.path, storageDir: opts.storageDir, id: f.id,
    preview: evidence, context: f.uiContext, ...(kind === "acceptance" ? { acceptance: f.uiAcceptance } : {}) });
}
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const inside = (root: string, file: string) => {
  const rel = relative(realpathSync(root), realpathSync(file));
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../")) throw new Error("截图路径超出隔离 worktree");
  return realpathSync(file);
};
const routeMatches = (template: string, route: string) => {
  const a = template.split("/"), b = route.split("/");
  return a.length === b.length && a.every((part, index) => part.startsWith(":") ? !!b[index] : part === b[index]);
};
/** 导入和自动验收共用同一套覆盖要求，旧的冻结记录也要核对当前目标。 */
export function requireUiCoverage(target: string, comparisons: readonly UiComparison[]): void {
  const routes = new Set(comparisons.map(p => p.route));
  if (target === "#global-nav") {
    if (routes.size < 2) throw new Error("全局导航需包含一级与二级页面");
  } else if (!comparisons.some(p => routeMatches(target, p.route))) throw new Error("截图不是待审核页面");
  // 可以附带相邻页面，但也必须成套。
  for (const route of routes) for (const viewport of ["390x844", "1280x800"]) for (const theme of ["light", "dark"]) {
    if (!comparisons.some(p => p.route === route && p.viewport === viewport && p.theme === theme)) throw new Error(`缺少 ${viewport} ${theme} 对比图`);
  }
}
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const previewImageFile = (dir: string, id: string, attempt: number, index: number, phase: "before" | "after", kind: "preview" | "acceptance" = "preview") => {
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(id) || !Number.isInteger(attempt) || attempt < 1 || !Number.isInteger(index) || index < 0 || index > 19) throw new Error("无效截图编号");
  return join(dir, kind === "acceptance" ? "ui-acceptance" : "ui-previews", id, String(attempt), `${index}-${phase}.png`);
};

/** 只有版本、截图、回执全部通过后才允许补说明，锁住其余字段和截图登记。 */
export class UiDescriptionError extends Error {
  constructor(readonly fields: string[], readonly fingerprint: string) {
    super(`交付说明须为非空字符串：${fields.join("、")}`);
  }
}

function description(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value) && value.every(v => typeof v === "string")) return value.map(v => v.trim()).filter(Boolean).join("；");
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.every(([, v]) => typeof v === "string" && v.trim())) return entries.map(([k, v]) => `${k}：${v}`).join("；");
  }
  return "";
}

/** 未完成、漏图、错配、相同回执、文件被改写一律拒绝；不把部分结果标成 ready。 */
export function importUiPreview(opts: { root: string; storageDir: string; id: string; preview: UiPreview; context: UiContext; acceptance?: UiAcceptance }): Pick<UiPreview, "summary" | "fixture" | "comparisons"> {
  const dir = opts.acceptance ? acceptanceDir(opts.root, opts.id) : previewDir(opts.root, opts.id, opts.preview.attempt, opts.preview.startedAt);
  if (!existsSync(join(dir, "comparison.json"))) {
    // 失败交付与成功交付分开：展示真正原因，但绝不放宽截图批准条件。
    let reason: string | undefined;
    try {
      const file = inside(opts.root, join(dir, "failure.json"));
      if (statSync(file).size <= 16_384) {
        const failure = JSON.parse(readFileSync(file, "utf8"));
        if (failure.findingId === opts.id && failure.sourceCommit === opts.context.sourceCommit && failure.status === "failed" && typeof failure.reason === "string") reason = failure.reason.trim().slice(0, 300);
      }
    } catch { /* 没有可信的失败记录时，交由会话摘要补充。 */ }
    throw Object.assign(new Error(reason || "预览会话已结束，但未交付完整对比图；请查看预览会话后重试"), { code: reason ? "UI_EVIDENCE_FAILED" : "UI_EVIDENCE_MISSING" });
  }
  const manifest = JSON.parse(readFileSync(inside(opts.root, join(dir, "comparison.json")), "utf8"));
  if (manifest.findingId !== opts.id) throw new Error("截图交付与当前结论不匹配");
  if (!manifest.sourceCommit) throw new Error("截图交付缺少 sourceCommit，无法核实原始巡检版本；请补齐可核实的验收交付");
  if (manifest.sourceCommit !== opts.context.sourceCommit) throw new Error("截图交付与原始巡检代码版本不匹配");
  if (opts.acceptance && (manifest.baseCommit !== opts.acceptance.baseCommit || manifest.head !== opts.acceptance.head)) throw new Error("验收截图与本次修复提交不匹配");
  const captures = JSON.parse(readFileSync(inside(opts.root, join(dir, "captures.json")), "utf8")).captures;
  if (!Array.isArray(captures) || captures.length < 8 || captures.length > 40) throw new Error("手机 / 桌面明暗对比截图不完整");
  const receipts = new Set<string>();
  const pairs = new Map<string, UiComparison>();
  const buffers: Array<{ capture: UiCapture; data: Buffer }> = [];
  for (const c of captures) {
    if (!["before", "after"].includes(c.phase) || !["light", "dark"].includes(c.theme) || !/^\d{3,4}x\d{3,4}$/.test(c.viewport) || typeof c.route !== "string" || !c.route.startsWith("#/") || typeof c.receiptId !== "string" || !c.receiptId.trim() || receipts.has(c.receiptId) || !/^[a-f0-9]{64}$/.test(c.sha256)) throw new Error("截图登记不合法或回执重复");
    const data = readFileSync(inside(opts.root, resolve(opts.root, c.path)));
    if (data.length > 15 * 1024 * 1024 || !data.subarray(0, 8).equals(PNG) || digest(data) !== c.sha256) throw new Error("截图格式或内容哈希不匹配");
    const key = `${c.route}|${c.viewport}|${c.theme}|${c.state || "default"}`;
    let pair = pairs.get(key);
    if (!pair) { pair = { route: c.route, viewport: c.viewport, theme: c.theme, state: c.state || "default" } as UiComparison; pairs.set(key, pair); }
    if (pair[c.phase as "before" | "after"]) throw new Error("同一截图条件重复登记");
    const capture = { path: c.path, receiptId: c.receiptId, sha256: c.sha256 };
    pair[c.phase as "before" | "after"] = capture;
    receipts.add(c.receiptId);
    buffers.push({ capture, data });
  }
  const comparisons = [...pairs.values()];
  if (comparisons.some((p) => !p.before || !p.after)) throw new Error("Before / After 必须使用相同页面、视口、主题和交互状态");
  requireUiCoverage(opts.context.route, comparisons);
  const summary = description(manifest.summary), fixture = description(manifest.fixture);
  const missing = [!summary && "summary", !fixture && "fixture"].filter((k): k is string => !!k);
  const correction = opts.preview.correction;
  if (missing.length || correction) {
    const fields = correction?.fields ?? missing;
    const retained = Object.keys(manifest).sort().filter(k => !fields.includes(k)).map(k => [k, manifest[k]]);
    const fingerprint = digest(Buffer.from(JSON.stringify([retained, comparisons])));
    if (correction && correction.fingerprint !== fingerprint) throw new Error("补交时更改了原截图登记或其他交付字段");
    if (missing.length) throw new UiDescriptionError(missing, fingerprint);
  }
  for (const [index, pair] of comparisons.entries()) for (const phase of ["before", "after"] as const) {
    const file = previewImageFile(opts.storageDir, opts.id, opts.preview.attempt, index, phase, opts.acceptance ? "acceptance" : "preview");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, buffers.find((b) => b.capture === pair[phase])!.data, { mode: 0o600 });
  }
  return { summary: summary.slice(0, 2000), fixture: fixture.slice(0, 500), comparisons };
}

export function readUiPreviewImage(dir: string, id: string, preview: UiPreview, index: number, phase: "before" | "after", kind: "preview" | "acceptance" = "preview"): Buffer | undefined {
  if (preview.status !== "ready") return undefined;
  const capture = preview.comparisons?.[index]?.[phase];
  if (!capture) return undefined;
  try {
    const data = readFileSync(previewImageFile(dir, id, preview.attempt, index, phase, kind));
    return digest(data) === capture.sha256 ? data : undefined;
  } catch { return undefined; }
}
