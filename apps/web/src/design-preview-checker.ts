import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Context, Hono } from "hono";
import {
  MAX_CARD_SHOTS, RUNS_DIRNAME, deriveCandidateState, designL0Line, designL1Line, previewProblem, designSourceRoot, readDesignRegistry, resolveDesignContext,
  type DesignCandidateCheckResult, type DesignCandidateChecker, type DesignCandidateState, type DesignCandidateSummary, type DesignL0Finding, type DesignL1Finding, type DesignL2Summary, type DesignLayerEvidence, type DesignQualityMode,
} from "@pi-agent/runtime-sessions";
import { combineReviews, reviewDirections, type DirectionReview, type PreviewReviewInput, actionablePreviewFindings, designSystemExcerpt, pickPreviewShots, previewReviewLayer, shotLabel, type PreviewReviewResult, type PreviewReviewShot, type PreviewReviewer } from "./design-preview-review.js";

/**
 * 原型候选检查器（v4.30 P0-a，docs/requirements/v4.30-design-quality-loop）：
 *   1. 核对原型是技能脚本生成的（签名 + preview.json 哈希），读 preview.json / screens.json；
 *   2. 绑定身份：appId 在注册表里 → 该应用合同与 token；不在 → 临时范围 provisional；
 *   3. 平台自己算指纹（屏内容 + 清单 + 应用 token + 合同），不信工作区里任何状态文件；
 *   4. L0 静态规范检查：用宿主自己的 scripts/design-ratchet.mjs 同一套规则扫原型自己写的样式（不扫内联进来的应用 token / 主样式表）；
 *   5. 候选档案和事件写进宿主可信目录（不进工作区，被检查的模型改不了）。
 *   6. L1 浏览器检查（P0-b）：宿主 scripts/design-polish.mjs 的 runPreviewPolish 逐屏加载打包好的内屏，外壳单独验；截图放宿主目录给 L2 用。
 *   7. L2 视觉评审（P0-c）：把 L1 内屏截图（迭代稿另带上一版截图）、用户原话、规范摘要、L0 / L1 结论交给看图评审（Claude → Antigravity → Codex，额度耗尽换下一个）；
 *      没评成 / 结论不确定都记为没跑成，不是通过。
 */
const HOST_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const CANDIDATE_SCHEMA = 2;
export const QUALITY_POLICY_VERSION = "v4.30-p0c";
const MAX_JSON_BYTES = 32 * 1024 * 1024;
const MAX_L0_RECORDED = 50;
const MAX_HISTORY = 10;
const MAX_L1_RECORDED = 50;
/** 截图按候选保留最近这么多份，旧的删掉。 */
const KEEP_SHOT_RUNS = 40;
const RUN_ID = /^ui-\d{8}-\d{4}-[a-z0-9]{4}$/;

interface RatchetHit { rule: string; key: string; line: number; text: string }
interface Ratchet {
  scanCss(css: string, opts?: { file?: string; web?: boolean }): { hits: RatchetHit[]; exempt: number };
  scanDeprecatedCss(css: string, opts?: { file?: string }): { hits: RatchetHit[] } | RatchetHit[];
  RULES: Record<string, string>;
  DEPRECATED_TOKENS?: Record<string, string>;
}

interface PreviewTarget { direction: string; screen: string; viewport: string; theme: string }
interface ProbeItem extends PreviewTarget { state: string; kind: string; detail: string; where?: string }
interface PreviewPolishResult {
  status: "ok" | "skipped"; reason?: string; durationMs: number;
  problems: ProbeItem[]; advisories: ProbeItem[];
  shots: Array<PreviewTarget & { file: string; state: string }>;
  coverage: Array<PreviewTarget & { status: "passed" | "failed" | "skipped"; reason?: string }>;
  uncovered: Array<PreviewTarget & { reason: string }>;
  shell: { status: "passed" | "failed"; checked: number; problems: Array<{ kind: string; detail: string; where?: string }> } | null;
}
interface PreviewRunner { runPreviewPolish(opts: { screens: Array<{ direction: string; screen: string; html: string }>; targets: PreviewTarget[]; shellHtml?: string; out?: string; timeoutMs?: number; tokenCheck?: boolean }): Promise<PreviewPolishResult> }

export interface DesignQualityPolicy { version: string; preview: { mode: DesignQualityMode } }
/** 策略由平台持有：<storeDir>/policy.json；读不到就是观察期（shadow）。被检查的模型碰不到这个目录。 */
export function readQualityPolicy(storeDir: string): DesignQualityPolicy {
  try {
    const raw = JSON.parse(readFileSync(join(storeDir, "policy.json"), "utf8")) as { version?: unknown; preview?: { mode?: unknown } };
    const mode = raw?.preview?.mode === "enforced" ? "enforced" : "shadow";
    return { version: typeof raw.version === "string" ? raw.version : QUALITY_POLICY_VERSION, preview: { mode } };
  } catch { return { version: QUALITY_POLICY_VERSION, preview: { mode: "shadow" } }; }
}

/** 档案里的一层证据（比摘要多时间）。 */
interface StoredLayer extends DesignLayerEvidence { at: string }
export interface StoredCandidate {
  v: typeof CANDIDATE_SCHEMA;
  id: string;
  kind: "preview";
  appId: string;
  scope: "registered" | "provisional";
  contract: string;
  policy: { version: string; mode: DesignQualityMode };
  sourceFingerprint: string;
  baseline: string | null;
  requirementKey?: string;
  fidelity?: "sketch" | "hifi";
  /** state 是截图位置（首屏 / 滚底），pageState 是业务状态（空数据 / 加载等）。 */
  targets: Array<PreviewTarget & { state: string; route?: string; pageState?: string }>;
  state: DesignCandidateState;
  reasons: string[];
  layers: StoredLayer[];
  l0: DesignL0Finding[];
  styleNotes?: DesignL0Finding[];
  /** L1 阻断类问题（跨组合合并）与只记录类（含渲染规则 off-token-*）。 */
  l1: DesignL1Finding[];
  l1Advisories: DesignL1Finding[];
  /** L1 截图（相对 storeDir），L2 评审读这里。 */
  shots: Array<PreviewTarget & { file: string; state: string }>;
  uncovered: Array<PreviewTarget & { reason: string }>;
  /** L2 完整结果（评审没配 / 没截图时为空）。 */
  l2?: PreviewReviewResult;
  directionReviews?: DirectionReview[];
  root: string;
  session?: string;
  turnNo?: number;
  firstSeenAt: string;
  at: string;
  history: Array<{ fingerprint: string; state: DesignCandidateState; at: string }>;
}

export interface PreviewContractChange { path: string; change: "set" | "removed"; value?: string | number; note?: string }
export interface PreviewMeta { runId: string; appId: string; requirementKey?: string; requirementId?: string; recommendation?: string; fidelity?: unknown; realScreens?: unknown; noCurrentPage?: unknown; viewports?: unknown; themes?: unknown; baseline?: { runId?: string } | null; current?: Array<{ id: string; label?: string }>; directions: Array<{ id: string; name?: string; screens: Array<{ id: string; route?: string; state?: string }>; contractChanges?: PreviewContractChange[] }> }
export interface ScreensSnapshot { runId: string; appId: string; directions: Array<{ id: string; screens: Array<{ id: string; html: string }> }>; current?: Array<{ id: string; html: string }> }
/** 线上现状屏的「方向」名（与 preview.mjs 的 CURRENT_DIRECTION 一致）：它不是方案，只出截图给看图评审当「线上真实页面」对照。 */
export const CURRENT_DIRECTION = "现状";

const sha = (...parts: string[]) => { const h = createHash("sha256"); for (const p of parts) h.update(p).update("\0"); return h.digest("hex"); };
const readSmall = (file: string): string => { const raw = readFileSync(file); if (raw.byteLength > MAX_JSON_BYTES) throw new Error(`${file} 过大`); return raw.toString("utf8"); };
const asList = (v: unknown, fallback: string[]): string[] => Array.isArray(v) && v.length ? v.filter((x): x is string => typeof x === "string") : fallback;
/** 清单里的设备写法（phone / mobile / pc / desktop …）归一。 */
const normViewport = (v: string): string => (/phone|mobile|手机/i.test(v) ? "phone" : /pc|desktop|桌面/i.test(v) ? "pc" : v);

/** 这些内联样式属于应用自身（token 定义、应用主样式表），它们的存量问题归应用棘轮管，不算原型新写的。 */
export function isAppStylesheet(href: string, appCss: readonly string[]): boolean {
  const h = href.replace(/[?#].*$/, "").replace(/\\/g, "/");
  if (/(^|\/)\.design\/design-tokens\.css$/.test(h)) return true;
  if (/(^|\/)apps\/web\/public\/[^/]+\.css$/.test(h) || /(^|\/)apps\/[^/]+\/styles\.css$/.test(h)) return true;
  return appCss.some((css) => h === css || h.endsWith(`/${css}`));
}

interface StyleBlock { source: string; css: string; app: boolean }
/** 一屏里的样式：<style> 块（打包时内联的带 data-inlined-from）与 style="" 属性；平台注入的改动标记样式跳过。 */
export function screenStyles(html: string, appCss: readonly string[]): StyleBlock[] {
  const out: StyleBlock[] = [];
  for (const m of html.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi)) {
    const attrs = m[1] ?? "";
    if (/\bdata-pi-marks\b/.test(attrs)) continue;
    const from = /\bdata-inlined-from="([^"]*)"/.exec(attrs)?.[1];
    out.push({ source: from ? from.replace(/&quot;/g, '"').replace(/&amp;/g, "&") : "own", css: m[2] ?? "", app: !!from && isAppStylesheet(from, appCss) });
  }
  const attrs = [...html.replace(/<style\b[\s\S]*?<\/style>/gi, "").replace(/<script\b[\s\S]*?<\/script>/gi, "").matchAll(/\sstyle\s*=\s*(["'])([\s\S]*?)\1/gi)].map((m) => m[2] ?? "").filter((s) => s.trim());
  // 每个 style 属性单独一行，行号 = 第几个 style 属性
  if (attrs.length) out.push({ source: "style-attr", css: attrs.map((a) => `x{${a.replace(/[\r\n]+/g, " ")}}`).join("\n"), app: false });
  return out;
}

/** L0 静态：只扫原型自己写的样式；登记应用额外要求屏里真的引入了该应用的 token。 */
export function previewL0(snapshot: ScreensSnapshot, ratchet: Ratchet, opts: { registered: boolean; appCss: readonly string[] }): { findings: DesignL0Finding[]; screens: number; scanned: number; errors: string[] } {
  const merged = new Map<string, DesignL0Finding>();
  const errors: string[] = [];
  let screens = 0, scanned = 0;
  const add = (f: Omit<DesignL0Finding, "screens">, screen: string) => {
    const k = `${f.source}|${f.rule}|${f.key}|${f.line}`;
    const got = merged.get(k);
    if (got) { if (!got.screens.includes(screen)) got.screens.push(screen); } else merged.set(k, { ...f, screens: [screen] });
  };
  for (const d of snapshot.directions ?? []) for (const s of d.screens ?? []) {
    screens++;
    const screen = `${d.id}/${s.id}`;
    const blocks = screenStyles(String(s.html ?? ""), opts.appCss);
    for (const b of blocks) {
      if (b.app) continue;
      scanned++;
      try {
        for (const h of ratchet.scanCss(b.css, { file: b.source }).hits) add({ rule: h.rule, key: h.key, source: b.source, line: b.source === "style-attr" ? 0 : h.line, text: h.text, hint: ratchet.RULES[h.rule] ?? "改用设计 token" }, screen);
        const dep = ratchet.scanDeprecatedCss(b.css, { file: b.source });
        for (const h of Array.isArray(dep) ? dep : dep.hits) add({ rule: h.rule, key: h.key, source: b.source, line: b.source === "style-attr" ? 0 : h.line, text: h.text, hint: ratchet.DEPRECATED_TOKENS?.[h.key] ? `${h.key} 已弃用，改用 ${ratchet.DEPRECATED_TOKENS[h.key]}` : ratchet.RULES[h.rule] ?? "改用收敛后的主档 token" }, screen);
      } catch (e) { errors.push(`${screen} ${b.source}：${(e as Error).message.slice(0, 120)}`); }
    }
    if (opts.registered && !blocks.some((b) => b.app)) {
      add({ rule: "tokens-not-linked", key: "design-tokens.css", source: "screen", line: 0, text: "屏里没有引入应用的 design-tokens.css", hint: "用 <link rel=\"stylesheet\" href=\"…/.design/design-tokens.css\"> 引入目标应用的 token，再用 var(--…) 写样式" }, screen);
    }
  }
  return { findings: [...merged.values()], screens, scanned, errors };
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

export interface PreviewCheckerOptions { hostRoot?: string; storeDir: string; designRevisionsRoot?: string; now?: () => Date; l1TimeoutMs?: number; reviewer?: PreviewReviewer }

/** 宿主的棘轮脚本（含 postcss 依赖）不在就不启用（返回 undefined），整套原型候选检查自动关闭。 */
export async function createDesignPreviewChecker(opts: PreviewCheckerOptions): Promise<DesignCandidateChecker | undefined> {
  let ratchet: Ratchet;
  try { ratchet = await import(pathToFileURL(join(opts.hostRoot ?? HOST_ROOT, "scripts/design-ratchet.mjs")).href) as Ratchet; } catch { return undefined; }
  // 浏览器检查脚本可以不在：不在时 L1 记为没能运行（不是通过），L0 照跑。
  let runner: PreviewRunner | undefined;
  try { runner = await import(pathToFileURL(join(opts.hostRoot ?? HOST_ROOT, "scripts/design-polish.mjs")).href) as PreviewRunner; if (typeof runner.runPreviewPolish !== "function") runner = undefined; } catch { runner = undefined; }
  return async (input) => {
    const out: DesignCandidateCheckResult[] = [];
    for (const runId of input.runIds) {
      try { out.push(await checkOne(runId, input, ratchet, runner, opts)); } catch (e) { out.push({ status: "invalid", runId, reason: `检查失败：${(e as Error).message.slice(0, 160)}` }); }
    }
    return out;
  };
}

/** 一份原型现在的内容与身份：校验交付物、读清单与各屏、绑定应用合同、算平台指纹。检查和「确认这版」共用同一口径。 */
export interface CandidateSource {
  root: string; appRoot: string; dir: string; meta: PreviewMeta; metaRaw: string; screens: ScreensSnapshot; screensRaw: string;
  reg: ReturnType<typeof registeredAppOf>; contract: string; tokensRaw: string; fingerprint: string;
}
const registeredAppOf = (root: string, appId: string) => readDesignRegistry(root)?.apps.find((a) => a.appId === appId && a.mode !== "off");
export function readCandidateSource(root: string, runId: string, designRevisionsRoot?: string, hostRoot = HOST_ROOT): CandidateSource | { invalid: string } {
  if (!RUN_ID.test(runId)) return { invalid: "运行编号不合法" };
  const dir = join(root, RUNS_DIRNAME, runId);
  const bad = previewProblem(join(dir, "preview.html"));
  if (bad) return { invalid: `原型交付物不合法：${bad}` };
  const metaRaw = readSmall(join(dir, "preview.json"));
  const meta = JSON.parse(metaRaw) as PreviewMeta;
  if (!existsSync(join(dir, "screens.json"))) return { invalid: "缺少 screens.json（每屏的打包内容），无法检查" };
  const screensRaw = readSmall(join(dir, "screens.json"));
  const screens = JSON.parse(screensRaw) as ScreensSnapshot;
  if (screens.runId !== runId || meta.runId !== runId || screens.appId !== meta.appId) return { invalid: "screens.json 与 preview.json 的运行编号或应用对不上" };

  // 身份与合同
  const appRoot = designSourceRoot(root, hostRoot);
  const reg = registeredAppOf(appRoot, meta.appId);
  let contract = "临时范围", contractFp = "provisional";
  let tokensRaw = "", authority = reg?.tokenAuthority;
  if (reg) {
    let ctx;
    // 只解析这一个应用：不给 appIds 时只展开注册表前几个（提示词预算），排在后面的应用会被当成「未签发」
    try { ctx = resolveDesignContext(appRoot, { appIds: [reg.appId], ...(designRevisionsRoot ? { storeRoot: designRevisionsRoot } : {}) }).contexts.find((c) => c.appId === reg.appId); } catch { ctx = undefined; }
    authority = ctx?.authority ?? authority;
    contract = ctx?.revision ? ctx.revision.revision : "未签发";
    contractFp = ctx?.revision ? `${ctx.revision.revision}:${ctx.revision.digest}` : `unsigned:${ctx?.state ?? "unknown"}`;
    try { tokensRaw = readFileSync(join(appRoot, reg.workspace, ".design/design-tokens.css"), "utf8"); } catch { tokensRaw = ""; }
  }
  // 首次签发也要复核规范正文。按登记的相对路径和内容绑定，换槽不因绝对路径不同而误判换稿。
  const identity = reg ? JSON.stringify([reg.appId, reg.workspace, reg.adapterId, reg.primaryCss, reg.policyVersion, reg.tokenAuthority]) : "";
  const docs = reg ? ["DESIGN.md", authority === "design-md" ? "token-map.json" : "design-system.md"].map(name => {
    const file = join(appRoot, reg.workspace, ".design", name);
    return existsSync(file) ? readSmall(file) : "";
  }) : [];
  const fingerprint = sha(`candidate@${CANDIDATE_SCHEMA}`, metaRaw, screensRaw, identity, tokensRaw, ...docs, contractFp);
  return { root, appRoot, dir, meta, metaRaw, screens, screensRaw,
    reg: reg && authority ? { ...reg, tokenAuthority: authority } : reg, contract, tokensRaw, fingerprint };
}

/** 卡片上「确认这版」要用的：稿件类型与方案（含每个方案带来几处合同改动）。 */
export function candidateConfirmInfo(meta: PreviewMeta, reviews?: DirectionReview[]) {
  function outcome(id: string) {
    const r = reviews?.find((v) => v.id === id)?.result;
    if (!r) return {};
    return { fidelity: r.status === "ok" ? r.fidelityCheck ?? { verdict: "uncertain" as const, evidence: "未核对", gaps: [] }
      : { verdict: "uncertain" as const, evidence: r.reason, gaps: [] } };
  }
  return {
    fidelity: meta.fidelity === "hifi" ? "hifi" as const : "sketch" as const,
    directions: (meta.directions ?? []).map((d) => ({ ...outcome(d.id), id: String(d.id), name: String(d.name ?? d.id), ...(d.id === meta.recommendation ? { recommended: true } : {}), contractChanges: Array.isArray(d.contractChanges) ? d.contractChanges.length : 0 })),
  };
}

async function checkOne(runId: string, input: Parameters<DesignCandidateChecker>[0], ratchet: Ratchet, runner: PreviewRunner | undefined, opts: PreviewCheckerOptions): Promise<DesignCandidateCheckResult> {
  if (!RUN_ID.test(runId)) return { status: "invalid", runId, reason: "运行编号不合法" };
  const root = input.roots.find((r) => existsSync(join(r, RUNS_DIRNAME, runId, "preview.json")));
  if (!root) return { status: "invalid", runId, reason: "工作区里找不到这份原型的 preview.json" };
  const src = readCandidateSource(root, runId, opts.designRevisionsRoot, opts.hostRoot);
  if ("invalid" in src) return { status: "invalid", runId, reason: src.invalid };
  const { dir, meta, screens, reg, contract, fingerprint } = src;
  const registered = !!reg;

  const requirementKey = typeof meta.requirementKey === "string" && /^[a-f0-9]{64}$/.test(meta.requirementKey) ? meta.requirementKey : undefined;
  // 目标：方案 × 屏 × 设备 × 主题（L1 每个目标都看首屏 + 滚到底）
  const viewports = asList(meta.viewports, ["phone"]).map(normViewport);
  const themes = asList(meta.themes, ["light"]);
  const targets = (meta.directions ?? []).flatMap((d) => (d.screens ?? []).flatMap((s) => viewports.flatMap((viewport) => themes.map((theme) => ({
    direction: d.id, screen: s.id, viewport, theme, state: "initial", route: s.route, pageState: s.state ?? "initial",
  })))));

  const policy = readQualityPolicy(opts.storeDir);
  const file = join(opts.storeDir, "candidates", `${runId}.json`);
  let prev: StoredCandidate | undefined;
  try { prev = JSON.parse(readFileSync(file, "utf8")) as StoredCandidate; } catch { prev = undefined; }
  const at = (opts.now ?? (() => new Date()))().toISOString();

  // 内容没变就沿用证据；但上次评审没跑成（额度、登录、超时）而现在配了评审器时要重试，不能永远卡在「没跑成」
  const retryReview = prev?.layers?.some((l) => l.layer === "L1" && l.status === "skipped") || !!opts.reviewer && (prev?.layers?.find((l) => l.layer === "L2")?.status === "skipped"
    || prev?.directionReviews?.some((d) => previewReviewLayer(d.result).status === "skipped"));
  if (prev && prev.v === CANDIDATE_SCHEMA && prev.session === input.platformSessionId && !retryReview && prev.sourceFingerprint === fingerprint && prev.policy?.version === policy.version && prev.policy?.mode === policy.preview.mode) {
    return { status: "ok", candidate: { ...summaryOf(prev, true), ...candidateConfirmInfo(meta, prev.directionReviews) } };
  }

  const appCss = reg ? [reg.primaryCss, `${reg.workspace}/.design/design-tokens.css`].filter((x): x is string => !!x) : [];
  const scan = previewL0(screens, ratchet, { registered, appCss });
  const sketch = meta.fidelity !== "hifi";
  const l0 = sketch ? { ...scan, findings: [], errors: [] } : scan;
  const l0Layer: StoredLayer = l0.errors.length && !l0.findings.length
    ? { layer: "L0", status: "skipped", reason: l0.errors[0]!, at }
    : { layer: "L0", status: l0.findings.length ? "failed" : "passed", findings: l0.findings.length, ...(l0.errors.length ? { reason: `${l0.errors.length} 段样式解析失败，未检查` } : {}), at };
  const currentTargets = (screens.current ?? []).flatMap((s) => viewports.flatMap((viewport) => themes.map((theme) => ({ direction: CURRENT_DIRECTION, screen: s.id, viewport, theme, state: "initial" }))));
  const l1 = await previewL1({ runner, screens, targets, currentTargets, shellHtml: readShell(dir), shotsDir: join(opts.storeDir, "shots", runId), storeDir: opts.storeDir, tokenCheck: registered, ...(opts.l1TimeoutMs ? { timeoutMs: opts.l1TimeoutMs } : {}) });
  let directionReviews: DirectionReview[] | undefined;
  let l2: PreviewReviewResult | undefined, l2Why: string | undefined;
  if (!opts.reviewer) l2Why = "宿主没有配置看图评审";
  else if (!l1.shots.length) l2Why = "浏览器检查没有留下截图，无法评审";
  else {
    const abs = (s: StoredCandidate["shots"][number]): PreviewReviewShot => ({ ...s, file: join(opts.storeDir, s.file) });
    const request: PreviewReviewInput = {
      runId, appId: meta.appId, scope: registered ? "registered" : "provisional", contract, requirement: String((meta as { requirement?: unknown }).requirement ?? ""),
      fidelity: sketch ? "sketch" : "hifi",
      ...realScreensOf(meta),
      ...(currentTargets.length ? { noCurrentPage: undefined } : {}),
      ...(input.userText ? { userText: input.userText } : {}),
      ...(reg ? { designSystem: designSystemExcerpt(src.appRoot, reg.workspace, reg.tokenAuthority) } : {}),
      shots: l1.shots.map(abs), baselineShots: baselineShots(opts.storeDir, meta, targets, root, input.platformSessionId).map(abs),
      l0: l0.findings.map(designL0Line), l1: l1.findings.map(designL1Line),
    };
    if (sketch) l2 = await opts.reviewer(request);
    else {
      directionReviews = await reviewDirections(request, meta.directions, (r) => {
        const id = r.shots[0]!.direction;
        return opts.reviewer!({ ...r, l0: l0.findings.filter((f) => f.screens.some((s) => s.startsWith(id + "/"))).map(designL0Line),
          l1: l1.findings.filter((f) => f.screen.startsWith(id + "/") || f.screen === "外壳").map(designL1Line) });
      });
      l2 = combineReviews(directionReviews.map((d) => d.result));
    }
  }
  const layers: StoredLayer[] = [
    l0Layer,
    { ...l1.layer, at },
    { ...previewReviewLayer(l2, l2Why), at },
  ];
  const { state, reasons } = deriveCandidateState(layers);
  const record: StoredCandidate = {
    v: CANDIDATE_SCHEMA, id: runId, kind: "preview", appId: meta.appId, scope: registered ? "registered" : "provisional", contract,
    policy: { version: policy.version, mode: policy.preview.mode }, sourceFingerprint: fingerprint, baseline: meta.baseline?.runId ?? null,
    ...(requirementKey ? { requirementKey } : {}), fidelity: sketch ? "sketch" : "hifi",
    targets, state, reasons, layers, ...(sketch ? { styleNotes: scan.findings.slice(0, MAX_L0_RECORDED) } : {}), l0: l0.findings.slice(0, MAX_L0_RECORDED),
    l1: l1.findings.slice(0, MAX_L1_RECORDED), l1Advisories: l1.advisories.slice(0, MAX_L1_RECORDED), shots: l1.shots, uncovered: l1.uncovered, ...(l2 ? { l2 } : {}), ...(directionReviews ? { directionReviews } : {}), root,
    ...(input.platformSessionId ? { session: input.platformSessionId } : {}), ...(input.turnNo !== undefined ? { turnNo: input.turnNo } : {}),
    firstSeenAt: prev?.firstSeenAt ?? at, at,
    history: prev ? [...(prev.history ?? []), { fingerprint: prev.sourceFingerprint, state: prev.state, at: prev.at }].slice(-MAX_HISTORY) : [],
  };
  writeAtomic(file, `${JSON.stringify(record, null, 2)}\n`);
  try {
    appendFileSync(join(opts.storeDir, "events.jsonl"), `${JSON.stringify({ at, runId, requirementKey, fidelity: record.fidelity, appId: record.appId, scope: record.scope, mode: record.policy.mode, state, fingerprint, session: record.session, turnNo: record.turnNo, screens: l0.screens, targets: targets.length, l0: { status: l0Layer.status, findings: l0.findings.length, rules: countRules(l0.findings) }, l1: { status: l1.layer.status, ...(l1.layer.reason ? { reason: l1.layer.reason } : {}), findings: l1.findings.length, kinds: countKinds(l1.findings), advisories: countKinds(l1.advisories), shots: l1.shots.length, uncovered: l1.uncovered.length, durationMs: l1.durationMs }, l2: l2Stats(l2, layers[2]!) })}\n`);
  } catch { /* 统计记不下来不影响结论 */ }
  pruneShots(opts.storeDir);
  return { status: "ok", candidate: { ...summaryOf(record, false, l0.findings), ...candidateConfirmInfo(meta, directionReviews) } };
}

/** 上一版候选在宿主目录里的截图（被清理了就没有，不影响这次评审）。 */
function baselineShots(storeDir: string, meta: PreviewMeta, targets: StoredCandidate["targets"], root: string, session?: string): StoredCandidate["shots"] {
  const baseline = meta.baseline?.runId;
  if (!baseline || !RUN_ID.test(baseline) || baseline === meta.runId || !meta.requirementKey) return [];
  try {
    const prev = JSON.parse(readFileSync(join(storeDir, "candidates", `${baseline}.json`), "utf8")) as StoredCandidate;
    if (prev.root !== root || prev.session !== session || prev.appId !== meta.appId || prev.requirementKey !== meta.requirementKey || prev.fidelity !== meta.fidelity) return [];
    // 多屏稿可能只有一屏沿用旧路由与业务状态，不能把同 run 其余页面混进上一版。
    const key = (t: PreviewTarget) => JSON.stringify([t.direction, t.screen, t.viewport, t.theme]);
    const wanted = new Map(targets.map(t => [key(t), t]));
    const matched = new Set(prev.targets.filter(t => {
      const next = wanted.get(key(t));
      return next && next.route === t.route && next.pageState === t.pageState;
    }).map(key));
    const prefix = `shots/${baseline}/`;
    return (prev.shots ?? []).filter(s => matched.has(key(s)) && s.file.startsWith(prefix)
      && CARD_SHOT_NAME.test(s.file.slice(prefix.length)) && existsSync(join(storeDir, s.file)));
  } catch { return []; }
}

function l2Stats(r: PreviewReviewResult | undefined, layer: DesignLayerEvidence): Record<string, unknown> {
  if (!r) return { status: layer.status, ...(layer.reason ? { reason: layer.reason } : {}) };
  if (r.status !== "ok") return { status: layer.status, reason: r.reason, attempts: r.attempts.map((a) => a.reviewer), durationMs: r.durationMs };
  const bySeverity = r.findings.reduce<Record<string, number>>((m, f) => { m[f.severity] = (m[f.severity] ?? 0) + 1; return m; }, {});
  return { status: layer.status, reviewer: r.reviewer, verdict: r.verdict, weightedScore: r.weightedScore, scores: r.dimensionScores, findings: bySeverity, actionable: actionablePreviewFindings(r.findings).length, shots: r.shots.length, baselineShots: r.shots.filter((s) => s.baseline).length, attempts: r.attempts.map((a) => a.reviewer), durationMs: r.durationMs };
}

function l2Summary(r: PreviewReviewResult | undefined): DesignL2Summary | undefined {
  if (!r || r.status !== "ok") return undefined;
  const must = actionablePreviewFindings(r.findings);
  return {
    reviewer: r.reviewer, verdict: r.verdict, ...(r.weightedScore !== undefined ? { weightedScore: r.weightedScore } : {}),
    findings: must.map((f) => ({ severity: f.severity, target: f.target, location: f.location, evidence: f.evidence, fix: f.fix, confidence: f.confidence })), others: r.findings.length - must.length,
    ...(r.fidelityCheck ? { fidelity: { verdict: r.fidelityCheck.verdict, evidence: r.fidelityCheck.evidence, gaps: r.fidelityCheck.gaps.slice(0, 3) } } : {}),
  };
}

/** preview.json 里高保真稿的真实页面屏与「没有现状页」说明（打包脚本写的；格式不对就当没有）。 */
export function realScreensOf(meta: Pick<PreviewMeta, "realScreens" | "noCurrentPage">): { realScreens?: string[]; noCurrentPage?: string } {
  const real = Array.isArray(meta.realScreens) ? meta.realScreens.filter((x): x is string => typeof x === "string" && /^[^/]{1,60}\/[^/]{1,60}$/.test(x)).slice(0, 20) : [];
  const none = typeof meta.noCurrentPage === "string" ? meta.noCurrentPage.trim().slice(0, 200) : "";
  return { ...(real.length ? { realScreens: real } : {}), ...(none ? { noCurrentPage: none } : {}) };
}

const readShell = (dir: string): string | undefined => { try { return readSmall(join(dir, "preview.html")); } catch { return undefined; } };

/** 同一屏、同一类问题、同一元素跨设备 / 主题 / 状态合并成一条。 */
export function mergeProbeItems(items: readonly ProbeItem[]): DesignL1Finding[] {
  const merged = new Map<string, DesignL1Finding>();
  for (const p of items) {
    const screen = `${p.direction}/${p.screen}`;
    const key = `${screen}|${p.kind}|${p.where ?? p.detail}`;
    const combo = `${p.viewport}/${p.theme}/${p.state}`;
    const got = merged.get(key);
    if (got) { if (!got.combos.includes(combo)) got.combos.push(combo); } else merged.set(key, { kind: p.kind, detail: p.detail, ...(p.where ? { where: p.where } : {}), screen, combos: [combo] });
  }
  return [...merged.values()];
}

interface L1Outcome { layer: DesignLayerEvidence; findings: DesignL1Finding[]; advisories: DesignL1Finding[]; shots: StoredCandidate["shots"]; uncovered: StoredCandidate["uncovered"]; durationMs: number }

/** L1：结果按「有阻断问题 → failed；有目标没检查成 / 没覆盖 → skipped（不是通过）；全查过且干净 → passed」归类。 */
async function previewL1(o: { runner: PreviewRunner | undefined; screens: ScreensSnapshot; targets: PreviewTarget[]; currentTargets?: PreviewTarget[]; shellHtml?: string; shotsDir: string; storeDir: string; tokenCheck: boolean; timeoutMs?: number }): Promise<L1Outcome> {
  const none = (reason: string): L1Outcome => ({ layer: { layer: "L1", status: "skipped", reason }, findings: [], advisories: [], shots: [], uncovered: [], durationMs: 0 });
  if (!o.runner) return none("宿主没有浏览器检查脚本");
  try { rmSync(o.shotsDir, { recursive: true, force: true }); } catch { /* 旧截图删不掉不影响新检查 */ }
  const screens = (o.screens.directions ?? []).flatMap((d) => (d.screens ?? []).map((s) => ({ direction: d.id, screen: s.id, html: String(s.html ?? "") })));
  const r = await o.runner.runPreviewPolish({ screens, targets: o.targets, ...(o.shellHtml ? { shellHtml: o.shellHtml } : {}), out: o.shotsDir, tokenCheck: o.tokenCheck, ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) });
  if (r.status !== "ok") return { ...none(r.reason ?? "浏览器检查没能运行"), durationMs: r.durationMs };
  const shellItems: ProbeItem[] = (r.shell?.problems ?? []).map((p) => ({ direction: "外壳", screen: "", viewport: "pc", theme: "light", state: "initial", ...p }));
  const findings = mergeProbeItems([...r.problems, ...shellItems]).map((f) => (f.screen === "外壳/" ? { ...f, screen: "外壳" } : f));
  const advisories = mergeProbeItems(r.advisories);
  const key = ({ direction, screen, viewport, theme }: PreviewTarget) => JSON.stringify([direction, screen, viewport, theme]);
  const receipts = new Map(r.coverage.map((c) => [key(c), c]));
  const uncovered = new Set(r.uncovered.map(key));
  const captured = new Set(r.shots.filter((s) => s.state === "initial" && existsSync(s.file)).map(key));
  const notChecked = o.targets.flatMap((t) => {
    const receipt = receipts.get(key(t));
    if (uncovered.has(key(t))) return [];
    if (!receipt || receipt.status !== "passed") return [receipt?.reason || "没有通过回执"];
    return captured.has(key(t)) ? [] : ["没有首屏截图"];
  });
  const shots = r.shots.map((s) => ({ ...s, file: relative(o.storeDir, s.file).split("\\").join("/") }));
  // 线上现状屏单独截图（不进外壳检查的屏数，问题也不算候选稿的）：只为看图评审拿到「线上真实页面」对照；截不成就没有对照，不影响其他检查
  if (o.currentTargets?.length && o.screens.current?.length) {
    try {
      const rc = await o.runner.runPreviewPolish({ screens: o.screens.current.map((s) => ({ direction: CURRENT_DIRECTION, screen: s.id, html: String(s.html ?? "") })), targets: o.currentTargets, out: o.shotsDir, tokenCheck: false, ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) });
      if (rc.status === "ok") shots.push(...rc.shots.map((s) => ({ ...s, file: relative(o.storeDir, s.file).split("\\").join("/") })));
    } catch { /* 对照截图是加分项 */ }
  }
  const layer: DesignLayerEvidence = findings.length
    ? { layer: "L1", status: "failed", findings: findings.length }
    : notChecked.length || r.uncovered.length || (o.shellHtml && !r.shell)
      ? { layer: "L1", status: "skipped", reason: [notChecked.length ? `${notChecked.length} 个目标没检查成（${notChecked[0]}）` : "", r.uncovered.length ? `${r.uncovered.length} 个目标未覆盖（${r.uncovered[0]!.reason}）` : ""].filter(Boolean).join("；") || "预览外壳没检查" }
      : { layer: "L1", status: "passed", findings: 0 };
  return { layer, findings, advisories, shots, uncovered: r.uncovered, durationMs: r.durationMs };
}

const countKinds = (fs: readonly DesignL1Finding[]): Record<string, number> => fs.reduce<Record<string, number>>((m, f) => { m[f.kind] = (m[f.kind] ?? 0) + 1; return m; }, {});

function pruneShots(storeDir: string): void {
  try {
    const root = join(storeDir, "shots");
    const dirs = readdirSync(root).filter((n) => RUN_ID.test(n)).map((n) => ({ n, at: statSync(join(root, n)).mtimeMs })).sort((a, b) => b.at - a.at);
    for (const d of dirs.slice(KEEP_SHOT_RUNS)) rmSync(join(root, d.n), { recursive: true, force: true });
  } catch { /* 清理失败不影响检查 */ }
}

const countRules = (fs: readonly DesignL0Finding[]): Record<string, number> => fs.reduce<Record<string, number>>((m, f) => { m[f.rule] = (m[f.rule] ?? 0) + 1; return m; }, {});

function summaryOf(c: StoredCandidate, unchanged: boolean, l0 = c.l0): DesignCandidateSummary {
  return {
    runId: c.id, appId: c.appId, scope: c.scope, contract: c.contract, mode: c.policy.mode, state: c.state, fingerprint: c.sourceFingerprint, unchanged,
    targets: c.targets.length, layers: c.layers.map(({ at: _at, ...l }) => l), l0, l1: c.l1 ?? [], shots: c.shots?.length ?? 0, ...(l2Summary(c.l2) ? { l2: l2Summary(c.l2)! } : {}), reasons: c.reasons,
    shotList: cardShots(c),
  };
}

/** 卡片截图的文件名白名单（与 design-polish.mjs 的 screenFile 命名一致）；截图接口按同一规则校验。 */
export const CARD_SHOT_NAME = /^[A-Za-z0-9_-]{1,160}\.png$/;
export const isCandidateRunId = (id: string): boolean => RUN_ID.test(id);

/**
 * 卡片上放哪几张图：先放视觉评审点名的、再放浏览器检查有问题的（含滚到底），最后每屏按手机浅色优先补齐。
 * 只放本候选目录里的图（上一版截图不放卡片），文件名不合规的直接丢。
 */
function cardShots(c: StoredCandidate, max = MAX_CARD_SHOTS): Array<{ name: string; label: string }> {
  const prefix = `shots/${c.id}/`;
  const own = (c.shots ?? []).filter((s) => s.file.startsWith(prefix) && CARD_SHOT_NAME.test(s.file.slice(prefix.length)));
  const key = (t: PreviewTarget & { state?: string }) => `${t.direction}/${t.screen}/${t.viewport}/${t.theme}/${t.state ?? ""}`;
  const out: typeof own = [];
  const add = (s: (typeof own)[number] | undefined) => { if (s && !out.includes(s) && out.length < max) out.push(s); };
  const review = c.l2?.status === "ok" ? c.l2 : undefined;
  for (const f of review ? actionablePreviewFindings(review.findings) : []) {
    const shot = review!.shots[f.shot - 1];
    if (shot && !shot.baseline) add(own.find((s) => key(s) === key(shot)));
  }
  const problemKeys = new Set((c.l1 ?? []).flatMap((f) => f.combos?.length ? f.combos.map((cb) => `${f.screen}/${cb}`) : []));
  for (const s of own) if (problemKeys.has(`${s.direction}/${s.screen}/${s.viewport}/${s.theme}/${s.state}`)) add(s);
  for (const s of pickPreviewShots(own.map((s) => ({ ...s })), [], max)) add(own.find((o) => key(o) === key(s)));
  return out.map((s) => ({ name: s.file.slice(prefix.length), label: shotLabel(s) }));
}

/**
 * 卡片截图接口（v4.30 P0-d）：GET /api/design-harness/candidates/:runId/shots/:name。
 * 只读宿主候选目录 shots/<runId>/ 下按白名单命名的 png；与设计页同一个权限守卫。
 */
export function mountDesignCandidateShots(app: Hono, allowed: (c: Context) => boolean, storeDir: string | null): void {
  app.get("/api/design-harness/candidates/:runId/shots/:name", (c) => {
    c.header("Cache-Control", "private, no-store");
    if (!allowed(c)) return c.json({ error: "需要平台控制权限才能查看原型截图", code: "RT_FORBIDDEN" }, 403);
    const runId = c.req.param("runId"); const name = c.req.param("name");
    if (!storeDir || !RUN_ID.test(runId) || !CARD_SHOT_NAME.test(name)) return c.json({ error: "截图不存在", code: "NOT_FOUND" }, 404);
    const file = join(storeDir, "shots", runId, name);
    let body: Buffer;
    try { body = readFileSync(file); } catch { return c.json({ error: "截图已清理或不存在", code: "NOT_FOUND" }, 404); }
    c.header("Content-Type", "image/png");
    c.header("Cache-Control", "private, max-age=3600");
    return c.body(new Uint8Array(body));
  });
}
