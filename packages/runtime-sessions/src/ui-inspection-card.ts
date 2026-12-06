import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import type { InspectionCellStatus, PlatformInspection, PlatformInspectionScope, PlatformInspectionScopeMenu, PlatformInspectionSelection, PlatformInspectionResult, PlatformInspectionRule, PlatformInspectionScene, ProjectedEvent, SessionBinding } from "./types.js";

/**
 * 界面体检状态卡的数据来源（docs/requirements/ui-design-refinement）：
 * 平台看到技能脚本的工具事件（锁定清单 / 登记截图 / 生成报告）后，自己读运行目录里的计划、截图登记与报告，
 * 算出给用户看的启动、进度、结果，不靠模型转述——模型说漏、说轻都不影响用户看到的范围与覆盖率。
 */
export type InspectionTrigger = { kind: "menu" | "rules" | "lock" | "capture" | "report"; runId?: string };

const RUN_ARG = /--run\s+(ui-\d{8}-\d{4}-[a-z0-9]{4})/;
const RUN_ID = /ui-\d{8}-\d{4}-[a-z0-9]{4}/;

/**
 * 工具调用是不是体检流程的三个节点之一：锁定清单、登记截图（不含查询）、生成报告。
 * 命令里常用 shell 变量（`node $K/inspection-plan.mjs --run $RUN --lock`），文字里看不到完整路径和 run 编号，
 * 所以只看脚本文件名，run 编号优先取脚本输出里的字段，其次才是命令里的字面值。
 */
export function inspectionTrigger(command: string, output?: string): InspectionTrigger | undefined {
  const out = output ?? "";
  const literal = RUN_ARG.exec(command)?.[1];
  if (command.includes("inspection-plan.mjs") && /--lock\b/.test(command)) {
    // 输出被重定向 / 截断时拿不到 run 编号：照样算锁定节点，卡片改从脚本写的旁路记录（lock-record.json）里找
    const runId = RUN_ID.exec(outputPath(out, "locked") ?? "")?.[0] ?? literal;
    return { kind: "lock", ...(runId ? { runId } : {}) };
  }
  if (command.includes("inspection-plan.mjs") && /--confirm-rules\b/.test(command)) return { kind: "rules", runId: outputPath(out, "runId") ?? literal };
  // 只列维度的那条命令（不带 --select / --lock / --confirm-rules）：卡片内容读脚本写下的 scope-menu.json（不靠输出：
  // 有的运行时会截断、转义工具输出）；命令失败 / 没列出维度就没有这份文件，也就没有卡片
  if (command.includes("inspection-plan.mjs") && !/--(?:select|lock|confirm-rules|help)\b/.test(command)) return { kind: "menu", runId: outputPath(out, "runId") ?? literal };
  if (command.includes("record-capture.mjs") && !/--(?:list|shots)\b/.test(command)) return { kind: "capture", runId: outputPath(out, "runId") ?? literal };
  if (command.includes("generate-report.mjs")) return { kind: "report", runId: outputPath(out, "runId") ?? literal };
  return undefined;
}

/** 脚本输出里的某个路径字段（输出可能被运行时再转义一层，所以引号与反斜杠都容忍）。 */
export function outputPath(output: string | undefined, field: string): string | undefined {
  return new RegExp(`${field}\\\\?"\\s*:\\s*\\\\?"([^"\\\\]+)`).exec(output ?? "")?.[1];
}

type Json = Record<string, any>;
const readJson = (file: string): Json | undefined => {
  try { return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Json : undefined; } catch { return undefined; }
};
const sceneKey = (s: Json): string => `${s.route}|${s.viewport}|${s.theme}|${s.state ?? "initial"}`;

/** 截图路径转成工作目录相对路径（文件预览只认工作目录内的文件）；在工作目录外返回 undefined。 */
function workspaceRelative(path: unknown, workspace: string | undefined): string | undefined {
  if (typeof path !== "string" || !path) return undefined;
  const rel = isAbsolute(path) ? (workspace ? relative(workspace, path) : "") : path;
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : undefined;
}

/**
 * 检查矩阵：计划里的每个场景 + 截图登记 +（出报告后）逐场景结果。
 * 不适用 → na；报告里自动断言与截图检查都通过 → passed，任一失败 → failed；其余有截图 → shot，没有 → todo。
 */
function scenesOf(plan: Json, captures: Json[], workspace: string | undefined, usability?: Json[]): PlatformInspectionScene[] {
  const shots = new Map<string, Json>();
  for (const c of captures) { const prev = shots.get(sceneKey(c)); if (!prev || c.phase === "after" || prev.phase !== "after") shots.set(sceneKey(c), c); }
  const checks = new Map((usability ?? []).filter((u) => u && typeof u === "object").map((u) => [sceneKey(u), u]));
  return (plan.scenarios as Json[]).map((sc) => {
    const key = sceneKey(sc), cap = shots.get(key), u = checks.get(key), shot = cap ? workspaceRelative(cap.path, workspace) : undefined;
    let s: InspectionCellStatus = !sc.applicable ? "na" : cap ? "shot" : "todo";
    if (sc.applicable && u) {
      if (u.automatic?.status === "failed" || u.visual?.status === "failed") s = "failed";
      else if (u.automatic?.status === "passed" && u.visual?.status === "passed") s = "passed";
    }
    return { route: String(sc.route), viewport: String(sc.viewport), theme: sc.theme === "dark" ? "dark" : "light", state: String(sc.state ?? "initial"), s, ...(shot && sc.applicable ? { shot } : {}) };
  });
}

/** 规范清单与结论：没有 ruleChecks（运行中）时适用的都是 todo。 */
function rulesOf(plan: Json, checks?: Json[]): PlatformInspectionRule[] {
  const status = new Map((checks ?? []).filter((c) => c && typeof c === "object").map((c) => [String(c.id), c.status]));
  return (plan.rules as Json[]).map((r) => {
    const st = status.get(String(r.id));
    const s: PlatformInspectionRule["s"] = !r.applicable || st === "not_applicable" ? "na" : st === "passed" ? "passed" : st === "failed" ? "failed" : "todo";
    return { id: String(r.id), title: String(r.title ?? r.id), s };
  });
}

const workspaceOfRun = (runDir: string): string | undefined => {
  const w = readJson(join(runDir, "snapshot.json"))?.workspace;
  return typeof w === "string" ? w : undefined;
};
const capturesOf = (runDir: string): Json[] => {
  const c = readJson(join(runDir, "captures.json"))?.captures;
  return Array.isArray(c) ? c : [];
};

/** 清单锁定后的「体检已启动」卡；运行目录里读不到锁定计划返回 undefined。 */
export function startedCard(runDir: string): PlatformInspection | undefined {
  const locked = readJson(join(runDir, "inspection-plan.json"));
  const plan = locked?.plan;
  if (!plan || typeof locked?.sha256 !== "string" || !Array.isArray(plan.scenarios) || !Array.isArray(plan.rules) || !Array.isArray(plan.routes)) return undefined;
  const decisions: Json[] = Array.isArray(plan.routeDecisions) ? plan.routeDecisions : [];
  const scenes = scenesOf(plan, capturesOf(runDir), workspaceOfRun(runDir));
  return {
    runId: String(plan.runId), phase: "running", appId: String(plan.appId), planSha: locked.sha256,
    routes: plan.routes.map(String),
    excluded: decisions.filter((d) => d.included === false).map((d) => ({ route: String(d.route), reason: String(d.reason ?? "") })),
    rules: plan.rules.filter((r: Json) => r.applicable).length,
    scenarios: plan.scenarios.filter((s: Json) => s.applicable).length,
    autoExempt: plan.scenarios.filter((s: Json) => s.auto === true).length,
    captured: scenes.filter((s) => s.s !== "na" && s.s !== "todo").length,
    scenes, ruleItems: rulesOf(plan),
    runDir
  };
}

/** 登记截图后刷新进度；矩阵没变返回 undefined（不重复推送）。 */
export function progressCard(card: PlatformInspection): PlatformInspection | undefined {
  if (!card.runDir) return undefined;
  const plan = readJson(join(card.runDir, "inspection-plan.json"))?.plan;
  if (!plan || !Array.isArray(plan.scenarios)) return undefined;
  const scenes = scenesOf(plan, capturesOf(card.runDir), workspaceOfRun(card.runDir));
  if (JSON.stringify(scenes) === JSON.stringify(card.scenes)) return undefined;
  return { ...card, scenes, captured: scenes.filter((s) => s.s !== "na" && s.s !== "todo").length };
}

/** 出报告后：把同一张卡定格成结果（矩阵与规范按报告逐项填色，附结论摘要）。 */
export function doneCard(card: PlatformInspection, reportJson: string, workspace?: string): PlatformInspection | undefined {
  const result = resultOf(reportJson, workspace);
  const report = readJson(reportJson);
  const plan = report?.inspectionPlan ?? (card.runDir ? readJson(join(card.runDir, "inspection-plan.json"))?.plan : undefined);
  if (!report || !result || !plan || !Array.isArray(plan.scenarios) || !Array.isArray(plan.rules)) return undefined;
  const runDir = card.runDir ?? dirname(reportJson);
  const scenes = scenesOf(plan, capturesOf(runDir), workspaceOfRun(runDir) ?? workspace, report.usabilityChecks);
  return { ...card, phase: "done", scenes, ruleItems: rulesOf(plan, report.ruleChecks), captured: scenes.filter((s) => s.s !== "na" && s.s !== "todo").length, result };
}

/** 报告出来后的结果摘要：结论、覆盖率、没通过的状态、未解决问题与前几个问题。 */
export function resultOf(reportJson: string, workspace?: string): PlatformInspectionResult | undefined {
  const r = readJson(reportJson);
  if (!r || (r.mode !== "review" && r.mode !== "deliver")) return undefined;
  const rules: Json[] = Array.isArray(r.ruleChecks) ? r.ruleChecks.filter((x: Json) => x && x.status !== "not_applicable") : [];
  const scenes: Json[] = Array.isArray(r.usabilityChecks) ? r.usabilityChecks.filter((x: Json) => x && typeof x === "object") : [];
  const scenePassed = (s: Json) => s.automatic?.status === "passed" && s.visual?.status === "passed";
  const sceneFailed = (s: Json) => s.automatic?.status === "failed" || s.visual?.status === "failed";
  const findings: Json[] = (Array.isArray(r.findings) ? r.findings : []).filter((f: Json) => f && f.resolved !== true);
  const count = (sev: string) => findings.filter((f) => f.severity === sev).length;
  const rulesFailed = rules.filter((x) => x.status === "failed").length;
  const scenesFailed = scenes.filter(sceneFailed).length;
  const verdict = r.verification === "failed" || rulesFailed || scenesFailed ? "failed" : r.verification === "passed" ? "passed" : "partial";
  const html = join(dirname(reportJson), "report.html");
  const rel = workspace && existsSync(html) ? relative(workspace, html) : "";
  return {
    mode: r.mode, verdict,
    findings: { Critical: count("Critical"), Major: count("Major"), Minor: count("Minor"), Suggestion: count("Suggestion") },
    top: findings.slice(0, 8).map((f) => ({ id: String(f.id), severity: String(f.severity), location: String(f.location ?? ""), impact: String(f.impact ?? "") })),
    rulesPassed: rules.filter((x) => x.status === "passed").length, rulesFailed, rulesTotal: rules.length,
    scenesPassed: scenes.filter(scenePassed).length, scenesFailed, scenesTotal: scenes.length,
    unverifiedStates: [...new Set(scenes.filter((s) => !scenePassed(s)).map((s) => String(s.state ?? "initial")))].slice(0, 12),
    ...(rel && !rel.startsWith("..") && !isAbsolute(rel) ? { reportPath: rel } : {})
  };
}

const VERDICT_TEXT = { passed: "通过", failed: "未通过", partial: "部分未验证" } as const;

/** Cards keep their original seq, so tail pagination alone cannot refresh them.
 * Carry the bounded current card state with the authorized session view, including
 * after reconnect/restart. Recover a missed report event from its real artifact. */
export function inspectionUpdates(events: readonly ProjectedEvent[], binding: SessionBinding): ProjectedEvent[] {
  return events.filter(e => e.inspection).slice(-20).map(e => {
    let c = e.inspection!;
    const missingMatrix = !Array.isArray(c.scenes) || !Array.isArray(c.ruleItems);
    if (missingMatrix) {
      const initial = c.runDir ? startedCard(c.runDir) : undefined;
      c = { ...c, scenes: c.scenes ?? initial?.scenes ?? [], ruleItems: c.ruleItems ?? initial?.ruleItems ?? [] };
    }
    if (c.phase === 'running' || missingMatrix) {
      if (c.phase === 'running') c = progressCard(c) ?? c;
      const done = c.runDir ? doneCard(c, join(c.runDir, 'report.json'), binding.workspace) : undefined;
      const turn = binding.turns.find(t => t.turnNo === e.turnNo);
      if (done) c = done;
      else if (c.phase === 'running' && turn && ['completed', 'failed', 'cancelled', 'interrupted'].includes(turn.status)) {
        c = { ...c, phase: 'done', result: {
          mode: 'review', verdict: 'partial', findings: { Critical: 0, Major: 0, Minor: 0, Suggestion: 0 }, top: [],
          rulesPassed: 0, rulesFailed: 0, rulesTotal: c.rules, scenesPassed: 0, scenesFailed: 0, scenesTotal: c.scenarios,
          unverifiedStates: [], stopReason: '本轮已结束，但未生成体检报告；已登记的截图不代表场景验证通过。'
        } };
      }
    }
    const { runDir: _internal, ...display } = c;
    return { ...e, text: inspectionText(c), inspection: display };
  });
}

/* ------------------------- 体检范围卡片（勾选 + 确认规范适用性） ------------------------- */
const VIEWPORT_ALIAS: Record<string, string> = { "390x844": "phone", "1280x800": "pc" };

/** 脚本输出是整段 JSON，前后可能混着运行时加的文字：取第一个 { 到最后一个 }。 */
function parseJsonOutput(output: string | undefined): Json | undefined {
  const text = output ?? "";
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return undefined;
  const body = text.slice(a, b + 1);
  try { return JSON.parse(body) as Json; } catch { /* 有的运行时把输出再转义一层（\\"），下面还原再试 */ }
  try { return JSON.parse(body.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\")) as Json; } catch { return undefined; }
}

/** 工作区里脚本写下的运行目录文件（.ui-refinement-runs/<runId>/<name>），modifiedSince 之后改过的；读不到的跳过。 */
export function recentRunFiles(workspace: string, name: string, modifiedSince: number): Array<{ runId: string; text: string }> {
  const root = join(workspace, ".ui-refinement-runs");
  let names: string[] = [];
  try { names = readdirSync(root).filter((n) => RUN_ID.test(n)); } catch { return []; }
  const out: Array<{ runId: string; text: string }> = [];
  for (const n of names) {
    try {
      const file = join(root, n, name);
      if (statSync(file).mtimeMs >= modifiedSince) out.push({ runId: n, text: readFileSync(file, "utf8") });
    } catch { /* 没有这份文件就跳过 */ }
  }
  return out;
}
const strings = (v: unknown, max = 60): string[] => (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string").slice(0, max);

const emptyCard = (c: Pick<PlatformInspection, "runId" | "appId" | "routes" | "runDir"> & { scope: PlatformInspectionScope }): PlatformInspection => ({
  phase: "scoping", planSha: "", excluded: [], rules: 25, scenarios: 0, autoExempt: 0, captured: 0, scenes: [], ruleItems: [], ...c
});

/** 脚本只列维度（needSelection）的输出 → 「体检范围」卡片（等用户勾选）。 */
export function scopeCardFromMenu(output: string | undefined): PlatformInspection | undefined {
  const o = parseJsonOutput(output), d = o?.dimensions;
  if (!o || o.needSelection !== true || !d || !RUN_ID.test(String(o.runId)) || typeof o.runDir !== "string") return undefined;
  const routes = strings(o.requestedRoutes, 12);
  const menu: PlatformInspectionScopeMenu = {
    routes,
    viewports: (Array.isArray(d.viewports) ? d.viewports : []).filter((v: Json) => v && typeof v.id === "string").map((v: Json) => ({ id: String(v.id), label: String(v.label ?? v.id) })),
    themes: strings(d.themes, 2),
    states: (Array.isArray(d.states) ? d.states : []).filter((x: Json) => x && typeof x.id === "string").map((x: Json) => ({ id: String(x.id), required: x.required === true })),
    unavailable: (Array.isArray(d.unavailable) ? d.unavailable : []).filter((x: Json) => x && typeof x.id === "string").map((x: Json) => ({ id: String(x.id), reason: String(x.reason ?? "") }))
  };
  if (!routes.length || !menu.viewports.length || !menu.themes.length || !menu.states.length) return undefined;
  return emptyCard({ runId: String(o.runId), appId: String(o.appId ?? ""), routes, runDir: o.runDir, scope: { step: "select", menu } });
}

/** --confirm-rules 的输出 → 同一张卡进入「确认规范适用性」。用户还没提交勾选时不动。 */
export function scopeCardWithRules(card: PlatformInspection, output: string | undefined): PlatformInspection | undefined {
  const o = parseJsonOutput(output);
  if (!card.scope || !o || o.confirmed !== true || o.runId !== card.runId || typeof o.rulesDigest !== "string" || !Array.isArray(o.rules)) return undefined;
  if (!card.scope.selection) return undefined;
  const rules = o.rules.filter((r: Json) => r && typeof r.id === "string").slice(0, 40).map((r: Json) => ({
    id: String(r.id), title: String(r.title ?? r.id), applicable: r.applicable === true, reason: String(r.reason ?? ""), auto: r.auto === true }));
  return { ...card, scope: { ...card.scope, step: "rules", rules, rulesDigest: o.rulesDigest } };
}

/**
 * 卡片里的运行目录只有在能证明属于这个会话时才写：目录名就是 runId，且里面脚本写下的 snapshot.json 的 runId / 工作区与会话一致。
 * 防止拿卡片里的路径去写别处；写的也只有 user-selection.json / user-rules-confirmed.json 两个固定文件。
 */
export function safeRunDir(runDir: string | undefined, runId: string, workspace: string | undefined): string | undefined {
  if (!runDir || !workspace || !isAbsolute(runDir) || basename(runDir) !== runId) return undefined;
  const snap = readJson(join(runDir, "snapshot.json"));
  const root = typeof snap?.repoRoot === "string" ? snap.repoRoot : typeof snap?.workspace === "string" ? snap.workspace : "";
  return snap?.runId === runId && root && (root === workspace || workspace.startsWith(`${root}/`) || root.startsWith(`${workspace}/`)) ? runDir : undefined;
}

/** 运行目录用不了时给用户的话：目录已经不在了多半是运行环境的临时目录被清掉，让模型重新发起就能得到新卡。 */
function runDirProblem(runDir: string | undefined): string {
  return runDir && !existsSync(runDir)
    ? "这次体检的运行目录已经不在了（运行环境的临时目录被清理了）。请让模型重新发起这次体检，会生成一张新的范围卡片。"
    : "体检运行目录不属于这个会话的工作区，无法记录你的选择。请让模型重新发起这次体检。";
}

/** 用户在卡片上提交勾选：校验后写下 user-selection.json（脚本 --select 只认它），卡片进入 selected，并给出要发给模型的话。 */
export function submitScopeSelection(card: PlatformInspection, input: unknown, workspace: string | undefined): { card: PlatformInspection; message: string } {
  const scope = card.scope;
  if (card.phase !== "scoping" || !scope || scope.step !== "select") throw new Error("这张卡现在不在等你勾选的阶段");
  const dir = safeRunDir(card.runDir, card.runId, workspace);
  if (!dir) throw new Error(runDirProblem(card.runDir));
  const raw = (input && typeof input === "object" ? input : {}) as Json;
  const pick = (name: keyof PlatformInspectionSelection, allowed: string[]): string[] => {
    const v = strings(raw[name]);
    if (!v.length) throw new Error(`至少选一项：${name}`);
    for (const x of v) if (!allowed.includes(x)) throw new Error(`勾选里有不在可选范围内的${name}：${x}`);
    return allowed.filter((x) => v.includes(x));
  };
  const selection: PlatformInspectionSelection = {
    routes: pick("routes", scope.menu.routes), viewports: pick("viewports", scope.menu.viewports.map((v) => v.id)),
    themes: pick("themes", scope.menu.themes), states: pick("states", scope.menu.states.map((x) => x.id))
  };
  for (const st of scope.menu.states) if (st.required && !selection.states.includes(st.id)) throw new Error("首屏必选");
  mkdirSync(dir, { recursive: true });
  // 给模型用的现成参数也写进文件：消息里只放人话，不把命令行参数塞给用户看
  const cli = { viewports: selection.viewports.map((v) => VIEWPORT_ALIAS[v] ?? v), themes: selection.themes, states: selection.states };
  writeFileSync(join(dir, "user-selection.json"), JSON.stringify({ ...selection, cli: { routes: selection.routes, select: cli }, submittedAt: new Date().toISOString(), by: "user-card" }, null, 2));
  const label = (v: string) => scope.menu.viewports.find((x) => x.id === v)?.label ?? v;
  const total = selection.routes.length * selection.viewports.length * selection.themes.length * selection.states.length;
  const message = `体检范围已确认（我在卡片上勾选的，共 ${total} 个场景）：${selection.routes.length} 个页面 · ${selection.viewports.map(label).join("、")} · ${selection.themes.map((t) => (t === "dark" ? "夜间" : "浅色")).join("、")} · 状态 ${selection.states.join("、")}。`
    + `勾选已由平台记录在 ${join(dir, "user-selection.json")}，请原样使用其中 cli.routes / cli.select 作为 --routes / --select（不要改），然后 --confirm-rules。`;
  return { card: { ...card, routes: selection.routes, scope: { ...scope, step: "selected", selection } }, message };
}

/** 用户在卡片上确认规范适用性：写下 user-rules-confirmed.json（脚本 --lock 只认它，且指纹必须一致）。 */
export function confirmScopeRules(card: PlatformInspection, rulesDigest: unknown, workspace: string | undefined): { card: PlatformInspection; message: string } {
  const scope = card.scope;
  if (card.phase !== "scoping" || !scope || scope.step !== "rules" || !scope.rulesDigest) throw new Error("这张卡现在不在等你确认规范适用性的阶段");
  if (rulesDigest !== scope.rulesDigest) throw new Error("规范适用性已经更新，请刷新卡片后再确认");
  const dir = safeRunDir(card.runDir, card.runId, workspace);
  if (!dir) throw new Error(runDirProblem(card.runDir));
  writeFileSync(join(dir, "user-rules-confirmed.json"), JSON.stringify({ rulesDigest: scope.rulesDigest, confirmedAt: new Date().toISOString(), by: "user-card" }, null, 2));
  return { card: { ...card, scope: { ...scope, step: "ready" } }, message: "规范适用性已确认（我在卡片上点了确认）。请锁定清单并开始检查：inspection-plan.mjs --lock（原样运行，不要重定向）。" };
}

/**
 * 同一个会话里新一轮体检锁定后，上一轮还停在「进行中」的卡（废弃重来、改范围新建运行）不再挂着：
 * 定格成「已被新一轮取代」，免得用户看到一张永远 0 / N 的卡。已出结果的卡不动。
 */
export function supersededCard(card: PlatformInspection, newRunId: string): PlatformInspection {
  return { ...card, phase: "done", result: {
    mode: "review", verdict: "partial", findings: { Critical: 0, Major: 0, Minor: 0, Suggestion: 0 }, top: [],
    rulesPassed: 0, rulesFailed: 0, rulesTotal: card.rules, scenesPassed: 0, scenesFailed: 0, scenesTotal: card.scenarios,
    unverifiedStates: [], stopReason: `这一轮已被新一轮体检（${newRunId}）取代，没有出报告；以新一轮的卡和报告为准。`
  } };
}

/** 脚本锁定时写在工作区 .ui-refinement-runs/<runId>/lock-record.json 的旁路记录。 */
export interface LockRecord { runId: string; appId: string; sha256: string; lockedAt: string; runDir: string }
export function readLockRecord(dir: string): LockRecord | undefined {
  const r = readJson(join(dir, "lock-record.json"));
  return r && RUN_ID.test(String(r.runId)) && /^[0-9a-f]{64}$/.test(String(r.sha256)) && typeof r.runDir === "string"
    ? { runId: String(r.runId), appId: String(r.appId ?? ""), sha256: String(r.sha256), lockedAt: String(r.lockedAt ?? ""), runDir: r.runDir } : undefined;
}
/** 工作区里最近写下的锁定记录（modifiedSince 之后）：锁定命令的输出拿不到时，卡片靠它建起来。 */
export function recentLockRecords(workspace: string, modifiedSince: number): LockRecord[] {
  const root = join(workspace, ".ui-refinement-runs");
  let names: string[] = [];
  try { names = readdirSync(root).filter((n) => RUN_ID.test(n)); } catch { return []; }
  const out: LockRecord[] = [];
  for (const n of names) {
    try {
      if (statSync(join(root, n, "lock-record.json")).mtimeMs < modifiedSince) continue;
      const rec = readLockRecord(join(root, n));
      if (rec && rec.runId === n) out.push(rec);
    } catch { /* 没有记录就跳过 */ }
  }
  return out;
}

/** 不支持卡片的客户端 / 旧缓存看到的文字版。 */
export function inspectionText(c: PlatformInspection): string {
  const scope = c.routes.length > 2 ? `${c.routes.slice(0, 2).join("、")} 等 ${c.routes.length} 页` : c.routes.join("、");
  const head = `界面体检 · ${scope} · 按勾选范围`;
  if (c.phase === "done" && c.result) {
    const x = c.result;
    return `${head}：报告已交付，应用结论：${VERDICT_TEXT[x.verdict]}；场景 ${x.scenesPassed}/${x.scenesTotal} 通过，规范 ${x.rulesPassed}/${x.rulesTotal} 通过，未解决问题 ${x.findings.Critical + x.findings.Major + x.findings.Minor + x.findings.Suggestion} 个。`;
  }
  if (c.phase === "scoping") return `${head}：${c.scope?.step === "rules" ? "等你确认规范适用性" : c.scope?.step === "ready" ? "已确认，等待锁定" : c.scope?.step === "selected" ? "勾选已提交，正在生成计划" : "等你勾选体检范围"}。`;
  return `${head}：检查进行中；${c.rules} 条规范 · ${c.scenarios} 个场景，已检查 ${c.captured} 个${c.excluded.length ? `，${c.excluded.length} 页本次不检查` : ""}。`;
}
