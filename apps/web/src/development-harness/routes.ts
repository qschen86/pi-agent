/**
 * 研发记录的只读接口（docs/requirements/development-harness §P1a）：
 *   GET /api/development-harness/changes?stage=&phase=active|stuck|live|archived&source=&runtime=&stuck=1&attention=1&limit=&offset=   每项改动走到哪一步、卡在哪
 *   GET /api/development-harness/changes/:id                            一项改动的全部部署记录与反向验证结论
 *   GET /api/development-harness/baseline?since=YYYY-MM-DD               交付周期 / 人工介入 / 返工 / Token 基线
 * 输入全是已有记录（会话存储、部署历史、自愈 / 诊断记录、会话分支头），算一次缓存 60 秒；不写任何东西。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import type { UsageRecord } from "@pi-agent/runtime-sessions";
import { parseDeployHistoryLine } from "../deploy-history.js";
import { baseline, buildChanges, isStuck, linksFromFindings, needsAttention, phaseOf, STAGE_LABEL, stageOfOutcome, tokensOf, type BindingLike, type ChangeRecord, type ChangeSet, type OperationLike } from "./changes.js";

export interface DevelopmentHarnessDeps {
  runtime?: { store: { allBindings(): unknown[]; allOperations(): unknown[]; usageFor(id: string): UsageRecord[] } };
  /** 部署守候的根目录（when-idle/ 在它下面）；默认 PI_AGENT_GUI_ROOT 或 ~/.pi-agent-gui */
  guiRoot?: string;
  /** 主仓库：读 pi/* 分支头，找还没部署的提交；不给就只按部署记录算 */
  repoRoot?: string;
  selfHealFindings?: () => Parameters<typeof linksFromFindings>[0];
  diagnosticsFindings?: () => Array<Parameters<typeof linksFromFindings>[1][number] & { fix?: { reverseCheck?: { verdict: string; summary: string; checkedAt: string; head: string } } }>;
  allowed: (c: Context) => boolean;
  now?: () => Date;
  cacheMs?: number;
}

export function readChangeSet(deps: DevelopmentHarnessDeps): ChangeSet {
  const root = deps.guiRoot ?? process.env["PI_AGENT_GUI_ROOT"] ?? join(homedir(), ".pi-agent-gui");
  let history: string[] = [];
  try { history = readFileSync(join(root, "when-idle", "history.log"), "utf8").split("\n"); } catch { /* 没有部署服务：空 */ }
  const deploys = history.map((l, i) => parseDeployHistoryLine(l, i)).filter((x): x is NonNullable<typeof x> => !!x);
  const pending = new Set<string>();
  const reqDir = join(root, "when-idle", "requests");
  try {
    if (existsSync(reqDir)) for (const f of readdirSync(reqDir).filter((x) => x.endsWith(".json"))) {
      try { const s = (JSON.parse(readFileSync(join(reqDir, f), "utf8")) as { notifySession?: string }).notifySession; if (s) pending.add(s); } catch { /* 写到一半的请求：跳过 */ }
    }
  } catch { /* 读不了：当没有排队 */ }
  const branchHeads = new Map<string, string>();
  if (deps.repoRoot) {
    try {
      const out = execFileSync("git", ["-c", "core.fsmonitor=false", "-C", deps.repoRoot, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads/pi/"], { encoding: "utf8", timeout: 5_000 });
      for (const line of out.split("\n")) { const [ref, sha] = line.split(" "); if (ref && sha) branchHeads.set(ref, sha); }
    } catch { /* git 不可用：只按部署记录算 */ }
  }
  const store = deps.runtime?.store;
  return buildChanges({
    bindings: (store?.allBindings() ?? []) as BindingLike[],
    operations: (store?.allOperations() ?? []) as OperationLike[],
    deploys, pending, branchHeads,
    links: linksFromFindings(deps.selfHealFindings?.() ?? [], deps.diagnosticsFindings?.() ?? []),
    ...(store ? { tokens: (id: string) => tokensOf(store.usageFor(id)) } : {}),
    ...(deps.now ? { now: deps.now() } : {})
  });
}

const listItem = ({ deploys, ...rest }: ChangeRecord) => ({ ...rest, stageLabel: STAGE_LABEL[rest.stage], deployCount: deploys.length });

export function mountDevelopmentHarness(app: Hono, deps: DevelopmentHarnessDeps): void {
  let cached: { at: number; set: ChangeSet } | undefined;
  const now = () => (deps.now?.() ?? new Date()).getTime();
  const current = (): ChangeSet => {
    if (cached && now() - cached.at < (deps.cacheMs ?? 60_000)) return cached.set;
    cached = { at: now(), set: readChangeSet(deps) };
    return cached.set;
  };
  const guard = (c: Context) => {
    c.header("Cache-Control", "private, no-store");
    return deps.allowed(c) ? null : c.json({ error: "对外入口未开放查看权限", code: "DEV_HARNESS_FORBIDDEN" }, 403);
  };

  app.get("/api/development-harness/changes", (c) => {
    const denied = guard(c); if (denied) return denied;
    const set = current();
    const stage = c.req.query("stage"), source = c.req.query("source"), runtime = c.req.query("runtime"), phase = c.req.query("phase");
    const stuck = c.req.query("stuck") === "1", attention = c.req.query("attention") === "1";
    const limit = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? 100) || 100));
    const offset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);
    const list = set.changes.filter((x) => (!stage || x.stage === stage) && (!source || x.source === source) && (!runtime || x.runtime === runtime) && (!phase || phaseOf(x.stage, x.archived) === phase)
      && (!stuck || isStuck(x)) && (!attention || needsAttention(x)));
    // 列表不带每次部署的明细（一项改动可能十几条），详情接口再给
    return c.json({ generatedAt: set.generatedAt, total: list.length, excluded: set.excluded, changes: list.slice(offset, offset + limit).map(listItem) });
  });

  app.get("/api/development-harness/changes/:id", (c) => {
    const denied = guard(c); if (denied) return denied;
    const set = current();
    const change = set.changes.find((x) => x.id === c.req.param("id"));
    if (!change) return c.json({ error: "没有这项改动的记录", code: "DEV_HARNESS_NOT_FOUND" }, 404);
    const finding = change.source === "diagnostics" ? deps.diagnosticsFindings?.().find((f) => f.id === change.sourceRef) : undefined;
    const rc = finding?.fix?.reverseCheck;
    const detail = { ...change, stageLabel: STAGE_LABEL[change.stage], deploys: change.deploys.map((d) => { const st = stageOfOutcome(d.outcome, d.note); return { ...d, stage: st, stageLabel: st === "delivered" ? "上线" : STAGE_LABEL[st] }; }) };
    return c.json({ generatedAt: set.generatedAt, change: detail, ...(rc ? { reverseCheck: { verdict: rc.verdict, summary: rc.summary, checkedAt: rc.checkedAt, head: rc.head } } : {}) });
  });

  app.get("/api/development-harness/baseline", (c) => {
    const denied = guard(c); if (denied) return denied;
    const since = c.req.query("since");
    const sinceMs = since && /^\d{4}-\d{2}-\d{2}$/.test(since) ? Date.parse(`${since}T00:00:00+08:00`) : undefined;
    return c.json(baseline(current(), sinceMs !== undefined ? { sinceMs } : {}));
  });
}
