import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CANDIDATES_PER_TURN, MAX_CARD_LINES, MAX_CARD_SHOTS, deriveCandidateState, designCandidateCard, designCandidateNotice, previewRunsOfTurn, recentPreviewRuns, type DesignCandidateCheckInput, type DesignCandidateCheckResult, type DesignCandidateSummary } from "../src/design-candidate.js";
import { RuntimeSessionManager } from "../src/manager.js";
import type { ProjectedEvent } from "../src/types.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

const DEPLOYED = "/Users/u/.pi-agent-gui/slots/blue/skills/platform/ui-design-refinement";
const RUN = "ui-20261209-2100-ab12";
const ev = (e: Partial<ProjectedEvent> & { turnNo: number }): ProjectedEvent =>
  ({ key: `k-${Math.random()}`, kind: "tool", source: "stream", parserVersion: "t", availability: "recorded", seq: 1, ...e } as ProjectedEvent);
const draftRun = (turnNo: number, output = JSON.stringify({ ok: true, runId: RUN }), base = DEPLOYED, exitCode: number | undefined = 0) =>
  ev({ turnNo, tool: { name: "bash", input: JSON.stringify({ command: `node ${base}/scripts/draft.mjs --manifest m.json` }), output, status: "completed", ...(exitCode !== undefined ? { exitCode } : {}) } });

const summary = (o: Partial<DesignCandidateSummary> = {}): DesignCandidateSummary => ({
  runId: RUN, appId: "heji-web", scope: "registered", contract: "r0001", mode: "shadow", state: "needs-review", fingerprint: "f", unchanged: false, targets: 4,
  layers: [{ layer: "L0", status: "failed", findings: 1 }, { layer: "L1", status: "not-run", reason: "尚未接入原型（P0-b）" }, { layer: "L2", status: "not-run", reason: "尚未接入原型（P0-c）" }],
  l0: [{ rule: "color-literal", key: "color|#f00", source: "own", line: 3, text: "color: #f00", hint: "改用 var(--…)", screens: ["A/list"] }],
  reasons: ["规范检查发现 1 处问题", "浏览器检查：尚未接入原型（P0-b）"], ...o,
});

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("认出本轮交付的原型", () => {
  it("已部署技能的 draft.mjs 输出里的 runId；回复里带目录的 preview.html 也算", () => {
    expect(previewRunsOfTurn({ events: [draftRun(2)], since: 2, turnNo: 2, assistantText: "" })).toEqual([RUN]);
    expect(previewRunsOfTurn({ events: [], since: 2, turnNo: 2, assistantText: "看这里 .ui-refinement-runs/ui-20261209-2100-cd34/preview.html" })).toEqual(["ui-20261209-2100-cd34"]);
  });

  it("开发技能本身（非部署路径）、失败的出稿、别的轮次：不算", () => {
    expect(previewRunsOfTurn({ events: [draftRun(2, undefined, "/repo/skills/platform/ui-design-refinement")], since: 2, turnNo: 2, assistantText: "" })).toEqual([]);
    expect(previewRunsOfTurn({ events: [draftRun(2, undefined, DEPLOYED, 2)], since: 2, turnNo: 2, assistantText: "" })).toEqual([]);
    expect(previewRunsOfTurn({ events: [draftRun(1)], since: 2, turnNo: 2, assistantText: "" })).toEqual([]);
    expect(previewRunsOfTurn({ events: [], since: 2, turnNo: 2, assistantText: "preview.html 是怎么生成的" })).toEqual([]);
  });

  it("输出被截断时退回看本轮新写的 preview.json；没跑出稿脚本时不看目录", () => {
    const root = mkdtempSync(join(tmpdir(), "cand-runs-"));
    try {
      const mk = (id: string, at: number) => { const d = join(root, ".ui-refinement-runs", id); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "preview.json"), "{}"); utimesSync(join(d, "preview.json"), at / 1000, at / 1000); };
      const now = Date.now();
      mk("ui-20261209-2000-old1", now - 3_600_000); mk("ui-20261209-2100-new1", now);
      expect(recentPreviewRuns([root], now - 60_000)).toEqual(["ui-20261209-2100-new1"]);
      expect(previewRunsOfTurn({ events: [draftRun(2, "（输出已截断）")], since: 2, turnNo: 2, assistantText: "", roots: [root], sinceMs: now - 60_000 })).toEqual(["ui-20261209-2100-new1"]);
      expect(previewRunsOfTurn({ events: [], since: 2, turnNo: 2, assistantText: "", roots: [root], sinceMs: now - 60_000 })).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("一轮最多建档 MAX_CANDIDATES_PER_TURN 个（取最后几个）", () => {
    const ids = Array.from({ length: MAX_CANDIDATES_PER_TURN + 2 }, (_, i) => `ui-20261209-2100-x${String(i).padStart(3, "0")}`);
    const got = previewRunsOfTurn({ events: ids.map((id) => draftRun(2, JSON.stringify({ runId: id }))), since: 2, turnNo: 2, assistantText: "" });
    expect(got).toEqual(ids.slice(-MAX_CANDIDATES_PER_TURN));
  });
});

describe("候选状态由证据推出", () => {
  it("三层都通过才是已验收；没跑 / 没跑成 / 失败都是未验收并写明原因", () => {
    const pass = (layer: "L0" | "L1" | "L2") => ({ layer, status: "passed" as const });
    expect(deriveCandidateState([pass("L0"), pass("L1"), pass("L2")])).toEqual({ state: "accepted", reasons: [] });
    const r = deriveCandidateState([{ layer: "L0", status: "failed", findings: 2 }, { layer: "L1", status: "skipped", reason: "浏览器不在" }]);
    expect(r.state).toBe("needs-review");
    expect(r.reasons).toEqual(["规范检查发现 2 处问题", "浏览器检查没能运行（浏览器不在）", "视觉评审未运行"]);
    expect(deriveCandidateState([pass("L0"), pass("L1"), pass("L2")], { draftRequested: true }).state).toBe("draft");
  });

  it("时间线一行：观察期标只记录、写清应用与合同、原因和问题示例", () => {
    const text = designCandidateNotice(summary());
    expect(text).toContain("观察期，只记录、不拦");
    expect(text).toContain(`${RUN} 未验收`);
    expect(text).toContain("heji-web · 合同 r0001");
    expect(text).toContain("own:3 color: #f00");
    expect(designCandidateNotice(summary({ scope: "provisional", appId: "x", mode: "enforced", state: "accepted", reasons: [], l0: [] }))).toBe(`原型质量验收：${RUN} 已验收（未登记应用 · 临时范围）`);
  });

  it("视觉评审：写明哪个席位评的、综合分，只列要修的问题，其余折成建议条数", () => {
    const text = designCandidateNotice(summary({ l0: [], l2: { reviewer: "claude-code/opus", verdict: "revise", weightedScore: 3.2, findings: [{ severity: "major", target: "A/list 手机 390×844 浅色", location: "首屏资产区", evidence: "主金额不突出", fix: "放大", confidence: "high" }], others: 2 } }));
    expect(text).toContain("视觉评审（claude-code/opus，综合 3.2/5）：A/list 手机 390×844 浅色 首屏资产区——主金额不突出；另有 2 条建议");
    expect(designCandidateNotice(summary({ l2: { reviewer: "codex/gpt", verdict: "accept", findings: [], others: 0 } }))).toContain("视觉评审（codex/gpt）：没有必须修的问题");
  });
});

describe("时间线卡片数据（P0-d）", () => {
  it("问题行人话化并截到 MAX_CARD_LINES 条、记总数；截图截到 MAX_CARD_SHOTS 张；指纹只带前 12 位", () => {
    const l0 = Array.from({ length: 7 }, (_, i) => ({ ...summary().l0[0]!, line: i + 1 }));
    const l1 = Array.from({ length: 6 }, (_, i) => ({ kind: "h-scroll", detail: `宽 ${i}px`, screen: "A/list", combos: ["phone/light/initial"] }));
    const finding = { severity: "major", target: "A/list 手机 浅色", location: "首屏", evidence: "主金额不突出", fix: "放大", confidence: "high" };
    const card = designCandidateCard(summary({
      fingerprint: "0123456789abcdef0123", l0, l1,
      l2: { reviewer: "claude-code/opus", verdict: "revise", weightedScore: 3.4, findings: Array.from({ length: 6 }, () => finding), others: 2 },
      shotList: Array.from({ length: 10 }, (_, i) => ({ name: `A-list-phone-light-${i}.png`, label: `A/list ${i}` })),
    }));
    expect(card.l0).toHaveLength(MAX_CARD_LINES); expect(card.l0Total).toBe(7);
    expect(card.l0[0]).toContain("color: #f00");
    expect(card.l1).toHaveLength(MAX_CARD_LINES); expect(card.l1Total).toBe(6);
    expect(card.l2!.findings).toHaveLength(MAX_CARD_LINES); expect(card.l2Total).toBe(6); expect(card.l2!.others).toBe(2);
    expect(card.shots).toHaveLength(MAX_CARD_SHOTS);
    expect(card.version).toBe("0123456789ab");
    expect(JSON.stringify(card)).not.toMatch(/\/Users\//);
  });
});

describe("manager：回合结束后后台建档，只记录、不续发", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  let inputs: DesignCandidateCheckInput[];
  let next: DesignCandidateCheckResult[] | "throw";
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-cand-")); ws = join(dir, "work"); mkdirSync(ws);
    driver = new FakeDriver("codex"); inputs = [];
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true, platformSkills: { root: DEPLOYED } } as never);
    mgr.updateSettings({ workspaceRoots: [ws] }, "test"); await mgr.probe("codex");
    next = [{ status: "ok", candidate: summary() }];
    mgr.setDesignCandidateChecker(async (input) => { inputs.push(input); if (next === "throw") throw new Error("boom"); return next; });
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });
  const start = async (prompt = "出一版列表页设计稿") => {
    const { session } = await mgr.create({ idempotencyKey: "cand-create-1", runtimeKind: "codex", workspace: ws, title: "t", prompt, confirmedProfileVersion: mgr.profile("codex")!.checkedAt } as never, "test");
    await until(() => driver.turns.length === 1);
    return session.platformSessionId;
  };
  const finish = (n: number, text: string, tool?: ProjectedEvent["tool"]) => {
    if (tool) driver.turns[n]!.sink.event({ key: `tool-${n}`, kind: "tool", tool, source: "stream", parserVersion: "t", availability: "recorded" });
    driver.turns[n]!.sink.event({ key: `msg-${n}`, kind: "message", role: "assistant", text, source: "stream", parserVersion: "t", availability: "recorded" });
    driver.turns[n]!.finish({ status: "completed" });
  };
  const settle = async (pid: string) => { await until(() => mgr.store.binding(pid)!.status === "idle", 15000); await Promise.all([...mgr.designCandidateTasks]); await tick(50); };

  it("交付了原型：检查器拿到 runId 与根目录，时间线记一行，不续发", async () => {
    const pid = await start();
    finish(0, `稿子在 .ui-refinement-runs/${RUN}/preview.html。本次未使用界面打磨`, { name: "bash", input: JSON.stringify({ command: `node ${DEPLOYED}/scripts/draft.mjs --manifest m.json` }), output: JSON.stringify({ runId: RUN }), status: "completed", exitCode: 0 });
    await settle(pid);
    expect(inputs).toEqual([expect.objectContaining({ runIds: [RUN], roots: [realpathSync(ws)], platformSessionId: pid, turnNo: 1 })]);
    const notice = mgr.store.events(pid).find((e) => e.key === `design-candidate:1:${RUN}`)!;
    expect(notice.text).toContain("观察期，只记录、不拦");
    expect(notice.designCandidate).toMatchObject({ runId: RUN, state: "needs-review", mode: "shadow", l0Total: 1, shots: [] });
    expect(driver.turns).toHaveLength(1);
  });

  it("只有用户明确给出稿件意见才回传本会话已出过的候选，不采集普通讨论", async () => {
    const record = vi.fn();
    mgr.setDesignFeedback({ record, guidance: () => [] });
    const pid = await start();
    finish(0, `.ui-refinement-runs/${RUN}/preview.html。本次未使用界面打磨`);
    await settle(pid);
    const prompt = `${RUN} 否决方案 A，层级太深`;
    for (const [i, message] of ["喜欢这里的布局", prompt].entries()) {
      await mgr.sendTurn(pid, { idempotencyKey: "feedback-" + i, prompt: message, expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
      await until(() => driver.turns.length === i + 2);
      finish(i + 1, "收到");
      await settle(pid);
    }
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({ session: pid, turnNo: 3, prompt, candidates: [expect.objectContaining({ runId: RUN, version: "f" })] });
  });

  it("没交付原型：不调用检查器", async () => {
    const pid = await start("后端接口加个字段");
    finish(0, "改好了。");
    await settle(pid);
    expect(inputs).toEqual([]);
  });

  it("指纹没变（unchanged）不重复记；检查器出错只记审计，不影响会话", async () => {
    next = [{ status: "ok", candidate: summary({ unchanged: true }) }];
    const pid = await start();
    finish(0, `.ui-refinement-runs/${RUN}/preview.html。本次未使用界面打磨`);
    await settle(pid);
    expect(inputs).toHaveLength(1);
    expect(mgr.store.events(pid).some((e) => e.key.startsWith("design-candidate:"))).toBe(false);

    next = "throw";
    await mgr.sendTurn(pid, { idempotencyKey: "cand-turn-2", prompt: "再改一版", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "test");
    await until(() => driver.turns.length === 2);
    finish(1, `.ui-refinement-runs/${RUN}/preview.html。本次未使用界面打磨`);
    await settle(pid);
    expect(inputs).toHaveLength(2);
    expect(mgr.store.binding(pid)!.status).toBe("idle");
    expect(driver.turns).toHaveLength(2);
  });
});
