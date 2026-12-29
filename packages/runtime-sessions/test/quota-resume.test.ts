import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RuntimeSessionManager } from "../src/manager.js";
import { QUOTA_MISMATCH_RECHECK_MS, QUOTA_RESUME_FALLBACK_MS, QUOTA_RESUME_MARGIN_MS, QUOTA_RESUME_MAX_STREAK, QUOTA_RESUME_PROMPT, filterQuotaWindowsForModel, parseQuotaResetHint, planQuotaResume, stillExhaustedUntil } from "../src/quota-resume.js";
import { FakeDriver, until, tick } from "./fake-driver.js";

const NOW = Date.parse("2026-10-20T00:00:00.000Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();
const H = 3_600_000;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("planQuotaResume", () => {
  it("waits for the exhausted 5h window plus a margin", () => {
    const p = planQuotaResume({ windows: [{ label: "5 小时窗口", usedPercent: 100, resetsAt: at(2 * H) }, { label: "周窗口", usedPercent: 40, resetsAt: at(90 * H) }] }, NOW);
    expect(p).toMatchObject({ at: NOW + 2 * H + QUOTA_RESUME_MARGIN_MS, window: "5 小时窗口", known: true });
  });

  it("waits for the latest reset when both windows are exhausted", () => {
    const p = planQuotaResume({ windows: [{ label: "5 小时窗口", usedPercent: 100, resetsAt: at(H) }, { label: "周窗口", usedPercent: 100, resetsAt: at(50 * H) }] }, NOW);
    expect(p.at).toBe(NOW + 50 * H + QUOTA_RESUME_MARGIN_MS);
    expect(p.window).toBe("5 小时窗口、周窗口");
  });

  it("uses the earliest future reset when no percentage is known", () => {
    const p = planQuotaResume({ windows: [{ label: "5 小时窗口", usedPercent: null, resetsAt: at(H) }, { label: "周窗口", usedPercent: null, resetsAt: at(90 * H) }] }, NOW);
    expect(p.at).toBe(NOW + H + QUOTA_RESUME_MARGIN_MS);
  });

  it("ignores windows that already reset, and falls back to a later retry", () => {
    const p = planQuotaResume({ windows: [{ label: "5 小时窗口", usedPercent: 100, resetsAt: at(-H) }] }, NOW);
    expect(p).toMatchObject({ at: NOW + QUOTA_RESUME_FALLBACK_MS, known: false });
    expect(planQuotaResume(undefined, NOW).known).toBe(false);
  });

  it("专属积分包的到期日不算重置：不让远期的到期时间拖延续聊", () => {
    const pack = { label: "Qwen 专属", usedPercent: 100, resetsAt: at(30 * 24 * H) };
    const plan = { label: "套餐", usedPercent: 100, resetsAt: at(3 * H) };
    expect(planQuotaResume({ windows: [pack, plan] }, NOW)).toMatchObject({ at: NOW + 3 * H + QUOTA_RESUME_MARGIN_MS, window: "套餐", known: true });
    expect(stillExhaustedUntil({ windows: [pack, plan] }, NOW)).toBe(NOW + 3 * H);
  });

  it("QoderCN 的 Bot 专属积分不展示、也不计入额度：旧快照里也直接过滤", () => {
    const windows = [
      { label: "Bot 专属", usedPercent: 0, resetsAt: at(72 * H) },
      { label: "套餐", usedPercent: 100, resetsAt: at(3 * H) }
    ];
    expect(filterQuotaWindowsForModel({ windows }).map((w) => w.label)).toEqual(["套餐"]);
  });

  it("stillExhaustedUntil reports only unreset exhausted windows", () => {
    expect(stillExhaustedUntil({ windows: [{ label: "a", usedPercent: 100, resetsAt: at(H) }, { label: "b", usedPercent: 10, resetsAt: at(5 * H) }] }, NOW)).toBe(NOW + H);
    expect(stillExhaustedUntil({ windows: [{ label: "a", usedPercent: 100, resetsAt: at(-H) }] }, NOW)).toBeUndefined();
  });

  it("按模型分组过滤 Antigravity 多模型组窗口，不被其他满额模型组拖延，并支持报错里的 Resets in 提示", () => {
    const grouped = {
      windows: [
        { group: "Gemini Models", label: "5 小时窗口", usedPercent: 100, resetsAt: at(2 * H) },
        { group: "Gemini Models", label: "周窗口", usedPercent: 43, resetsAt: at(120 * H) },
        { group: "Claude and GPT models", label: "5 小时窗口", usedPercent: 0, resetsAt: at(5 * H) },
        { group: "Gemini 4 Argon", label: "周窗口", usedPercent: 100, resetsAt: at(160 * H) }
      ]
    };
    expect(filterQuotaWindowsForModel(grouped, { runtimeKind: "antigravity", model: "gemini-4-neon" }).map((w) => w.group))
      .toEqual(["Gemini Models", "Gemini Models"]);
    expect(filterQuotaWindowsForModel(grouped, { runtimeKind: "antigravity", model: "gemini-4-argon" }).map((w) => w.group))
      .toEqual(["Gemini 4 Argon"]);
    expect(filterQuotaWindowsForModel(grouped, { runtimeKind: "antigravity", model: "claude-opus-5-5" }).map((w) => w.group))
      .toEqual(["Claude and GPT models"]);
    // Neon 只等 Gemini Models 的 2 小时窗口，不被 Argon 的 160 小时周限拖延
    const neonPlan = planQuotaResume(grouped, NOW, { runtimeKind: "antigravity", model: "gemini-4-neon" });
    expect(neonPlan).toMatchObject({ at: NOW + 2 * H + QUOTA_RESUME_MARGIN_MS, window: "5 小时窗口", known: true });
    // Neon 重置后（10%），即使 Argon 仍是 100%，stillExhaustedUntil 也放行 Neon
    const afterReset = {
      windows: grouped.windows.map((w) => w.group === "Gemini Models" && w.label === "5 小时窗口" ? { ...w, usedPercent: 10 } : w)
    };
    expect(stillExhaustedUntil(afterReset, NOW, { runtimeKind: "antigravity", model: "gemini-4-neon" })).toBeUndefined();
    expect(stillExhaustedUntil(afterReset, NOW, { runtimeKind: "antigravity", model: "gemini-4-argon" })).toBe(NOW + 160 * H);
    // 快照里当前模型组还没来得及变成 100% 时，回退解析报错里的 Resets in 2h24m19s
    expect(parseQuotaResetHint("⚠ Individual quota reached. Resets in 2h24m19s.", NOW)).toBe(NOW + ((2 * 3600 + 24 * 60 + 19) * 1000));
    const hintedPlan = planQuotaResume(afterReset, NOW, {
      runtimeKind: "antigravity", model: "gemini-4-neon",
      reason: "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h24m19s."
    });
    expect(hintedPlan).toMatchObject({ at: NOW + ((2 * 3600 + 24 * 60 + 19) * 1000) + QUOTA_RESUME_MARGIN_MS, known: true });
  });
});

describe("额度读数与报错不一致", () => {
  const fresh = { windows: [
    { group: "Gemini Models", label: "5 小时窗口", usedPercent: 0.7, resetsAt: at(5 * H) },
    { group: "Gemini Models", label: "周窗口", usedPercent: 0.2, resetsAt: at(168 * H) },
    { group: "Claude and GPT models", label: "周窗口", usedPercent: 100, resetsAt: at(90 * H) }
  ] };
  const far = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 52h20m46s.";
  const opts = { runtimeKind: "antigravity" as const, model: "gemini-4-neon", reason: far };
  it("读数有额度但报错要等超过 5 小时：先 10 分钟后重核，不排到报错时间", () => {
    const p = planQuotaResume(fresh, NOW, opts);
    expect(p).toMatchObject({ at: NOW + QUOTA_MISMATCH_RECHECK_MS, known: false, mismatch: { rechecked: false } });
    expect(p.mismatch!.reportedResetAt).toBe(parseQuotaResetHint(far, NOW));
  });
  it("重核后再次被拒且读数仍有额度：才按报错时间等", () => {
    const hint = parseQuotaResetHint(far, NOW)!;
    const p = planQuotaResume(fresh, NOW, { ...opts, mismatchRechecked: true });
    expect(p).toMatchObject({ at: hint + QUOTA_RESUME_MARGIN_MS, known: true, mismatch: { rechecked: true } });
  });
  it("读数确实耗尽、或报错时间不超过 5 小时、或没有可对照的读数，都不算不一致", () => {
    const exhausted = { windows: fresh.windows.map((w) => w.group === "Gemini Models" && w.label === "周窗口" ? { ...w, usedPercent: 100 } : w) };
    expect(planQuotaResume(exhausted, NOW, opts)).toMatchObject({ known: true, window: "周窗口" });
    expect(planQuotaResume(exhausted, NOW, opts).mismatch).toBeUndefined();
    expect(planQuotaResume(fresh, NOW, { ...opts, reason: "Resets in 2h24m19s" }).mismatch).toBeUndefined();
    expect(planQuotaResume(undefined, NOW, { reason: far }).mismatch).toBeUndefined();
    expect(planQuotaResume({ windows: [] }, NOW, { reason: far }).mismatch).toBeUndefined();
  });
});

let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
let windows: Array<{ label: string; usedPercent: number | null; resetsAt: string | null }>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "rt-quota-resume-")); ws = join(dir, "work"); mkdirSync(ws);
  driver = new FakeDriver("codex");
  windows = [{ label: "5 小时窗口", usedPercent: 100, resetsAt: new Date(Date.now() + 2 * H).toISOString() }];
  driver.rateLimits = async () => ({ windows, source: "fake", sampledAt: new Date().toISOString(), available: true });
  mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver }, skipRecovery: true });
  mgr.updateSettings({ workspaceRoots: [ws] }, "local"); await mgr.probe("codex");
});
afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });

const binding = (id: string) => mgr.store.binding(id)!;
async function startSession() {
  const { session } = await mgr.create({ idempotencyKey: `c-${randomUUID()}`, runtimeKind: "codex", workspace: ws, title: "t", prompt: "第一轮", confirmedProfileVersion: mgr.profile("codex")!.checkedAt }, "local");
  await until(() => driver.turns.length === 1);
  return session.platformSessionId;
}
function end(n: number, r: { status: "completed" | "failed" | "unknown"; reason?: string; code?: string; processEnded?: string }) {
  const t = driver.turns[n - 1]!;
  driver.fingerprints.set(t.nativeId, `fp-after-${n}`);
  t.finish(r);
}
const limit = (n: number) => end(n, { status: "failed", reason: "You’ve hit your usage limit.", code: "usageLimitExceeded" });
/** 把待执行的续聊提前到现在并触发（真实定时器要等到窗口重置） */
function dueNow(id: string) {
  mgr.store.updateBinding(id, x => { x.quotaResume!.scheduledFor = new Date(Date.now() - 1000).toISOString(); }, undefined, { bump: false });
  (mgr as unknown as { setQuotaTimer(pid: string, at: number): void }).setQuotaTimer(id, Date.now());
}

describe("额度用尽后自动续聊", () => {
  it("额度提前恢复的最新采样立即唤醒旧预约，复核后只续聊一次", async () => {
    const id = await startSession();
    limit(1);
    await until(() => !!binding(id).quotaResume);
    const old = binding(id).quotaResume!.scheduledFor;
    await tick(10);
    let reads = 0;
    driver.rateLimits = async () => { reads++; return { windows, source: "fake", sampledAt: new Date().toISOString(), available: true }; };
    windows = [{ label: "5 小时窗口", usedPercent: 3, resetsAt: new Date(Date.now() + 5 * H).toISOString() }];
    await mgr.refreshRateLimit("codex");
    expect(Date.parse(binding(id).quotaResume!.scheduledFor)).toBeLessThan(Date.parse(old));
    await mgr.refreshRateLimit("codex");
    await until(() => driver.turns.length === 2, 4000);
    expect(reads).toBeGreaterThanOrEqual(3); // 恢复采样之外，发送前再次原生核验
    expect(driver.turns[1]!.args.prompt).toBe(QUOTA_RESUME_PROMPT);
    expect(binding(id).quotaResume).toBeUndefined();
    await tick(1100);
    expect(driver.turns).toHaveLength(2);
  });

  it("提前唤醒后若原生复核仍耗尽，就重新等待而不发送", async () => {
    const id = await startSession(); limit(1);
    await until(() => !!binding(id).quotaResume);
    await tick(10);
    windows = [{ label: "5 小时窗口", usedPercent: 3, resetsAt: new Date(Date.now() + 5 * H).toISOString() }];
    await mgr.refreshRateLimit("codex");
    expect(Date.parse(binding(id).quotaResume!.scheduledFor)).toBeLessThan(Date.now() + 1000);
    windows = [{ label: "5 小时窗口", usedPercent: 100, resetsAt: new Date(Date.now() + 3 * H).toISOString() }];
    await until(() => Date.parse(binding(id).quotaResume?.scheduledFor ?? "") > Date.now() + 2.9 * H, 4000);
    expect(driver.turns).toHaveLength(1);
  });

  it.each(["weekly", "unknown", "unavailable", "stale", "other-account", "cancelled"])("恢复采样不唤醒不可用或不匹配的等待：%s", async scenario => {
    const id = await startSession(); limit(1);
    await until(() => !!binding(id).quotaResume);
    const old = binding(id).quotaResume!.scheduledFor;
    await tick(10);
    const snapshot = { identityScopeId: binding(id).identityScopeId, runtimeKind: "codex" as const,
      available: scenario !== "unavailable", source: "fake", sampledAt: new Date().toISOString(),
      windows: [{ label: "5 小时窗口", usedPercent: scenario === "unknown" ? null : 3, resetsAt: new Date(Date.now() + 5 * H).toISOString() }] };
    if (scenario === "weekly") snapshot.windows.push({ label: "周窗口", usedPercent: 100, resetsAt: new Date(Date.now() + 100 * H).toISOString() });
    if (scenario === "stale") snapshot.sampledAt = new Date(Date.now() - H).toISOString();
    if (scenario === "other-account") snapshot.identityScopeId = "other-account";
    if (scenario === "cancelled") mgr.cancelQuotaResume(id, "local");
    (mgr as unknown as { saveRateLimit(s: typeof snapshot): void }).saveRateLimit(snapshot);
    expect(binding(id).quotaResume?.scheduledFor).toBe(scenario === "cancelled" ? undefined : old);
    expect(driver.turns).toHaveLength(1);
  });

  it("schedules after the window reset, then continues on its own once the quota is back", async () => {
    const id = await startSession();
    limit(1);
    await until(() => !!binding(id).quotaResume);
    const q = binding(id).quotaResume!;
    expect(binding(id).status).toBe("interrupted");
    expect(q).toMatchObject({ window: "5 小时窗口", known: true, turnNo: 1 });
    expect(Date.parse(q.scheduledFor)).toBeGreaterThan(Date.now() + 2 * H);
    expect(driver.turns).toHaveLength(1);

    windows = [{ label: "5 小时窗口", usedPercent: 3, resetsAt: new Date(Date.now() + 5 * H).toISOString() }];
    dueNow(id);
    await until(() => driver.turns.length === 2, 4000);
    expect(driver.turns[1]!.args.prompt).toBe(QUOTA_RESUME_PROMPT);
    expect(binding(id).quotaResume).toBeUndefined();
    expect(binding(id).quotaResumeStreak).toBe(1);
    end(2, { status: "completed" });
    await until(() => binding(id).status === "idle");
    expect(binding(id).quotaResumeStreak).toBeUndefined();
  });

  it("keeps waiting when the window has not really reset yet", async () => {
    const id = await startSession();
    limit(1);
    await until(() => !!binding(id).quotaResume);
    const later = new Date(Date.now() + 3 * H).toISOString();
    windows = [{ label: "5 小时窗口", usedPercent: 100, resetsAt: later }];
    dueNow(id);
    await until(() => Date.parse(binding(id).quotaResume?.scheduledFor ?? "") > Date.now() + 2.9 * H, 4000);
    expect(driver.turns).toHaveLength(1);
  });

  it("tells the directory when an interrupted session will auto-resume so the list can count down", async () => {
    const id = await startSession();
    limit(1);
    await until(() => !!binding(id).quotaResume);
    const q = binding(id).quotaResume!;
    const entry = (await mgr.directory()).entries.find(e => e.id === id)!;
    expect(entry.quotaResumeNext).toEqual({ scheduledFor: q.scheduledFor, window: q.window, known: q.known });
    // 人取消后标签随之消失，列表回到普通的「被中断」
    mgr.cancelQuotaResume(id, "local");
    expect((await mgr.directory()).entries.find(e => e.id === id)?.quotaResumeNext).toBeUndefined();
  });

  it("目录条目带上非实时的观察状态，会话列表据此在状态标签这一档提示「状态可能不是最新」", async () => {
    const id = await startSession();
    const find = async () => (await mgr.directory()).entries.find(e => e.id === id)!;
    expect((await find()).observation).toBeUndefined();
    mgr.store.updateBinding(id, x => { x.observation = "stale"; }, undefined, { bump: false });
    expect((await find()).observation).toBe("stale");
    mgr.store.updateBinding(id, x => { x.observation = "live"; }, undefined, { bump: false });
    expect((await find()).observation).toBeUndefined();
  });

  it("re-arms after being limited again and stops after the streak cap", async () => {
    const id = await startSession();
    limit(1);
    await until(() => !!binding(id).quotaResume);
    mgr.store.updateBinding(id, x => { x.quotaResumeStreak = QUOTA_RESUME_MAX_STREAK - 1; }, undefined, { bump: false });
    windows = [{ label: "5 小时窗口", usedPercent: 3, resetsAt: new Date(Date.now() + 5 * H).toISOString() }];
    dueNow(id);
    await until(() => driver.turns.length === 2, 4000);
    expect(binding(id).quotaResumeStreak).toBe(QUOTA_RESUME_MAX_STREAK);
    windows = [{ label: "5 小时窗口", usedPercent: 100, resetsAt: new Date(Date.now() + 2 * H).toISOString() }];
    limit(2);
    await until(() => binding(id).status === "interrupted" && driver.turns.length === 2);
    await tick(150);
    expect(binding(id).quotaResume).toBeUndefined(); // 达到上限：交还给人
    expect(binding(id).statusReason).toContain(`自动继续已达 ${QUOTA_RESUME_MAX_STREAK} 次上限，不再自动继续`);
  });

  it("a human message cancels the scheduled resume and resets the streak", async () => {
    const id = await startSession();
    limit(1);
    await until(() => !!binding(id).quotaResume);
    await mgr.sendTurn(id, { idempotencyKey: `h-${randomUUID()}`, prompt: "我来接手", expectedRevision: binding(id).bindingRevision }, "local");
    expect(binding(id).quotaResume).toBeUndefined();
    await until(() => driver.turns.length === 2);
    end(2, { status: "completed" });
    await tick(100);
    expect(driver.turns).toHaveLength(2);
  });

  it("can be cancelled explicitly", async () => {
    const id = await startSession();
    limit(1);
    await until(() => !!binding(id).quotaResume);
    mgr.cancelQuotaResume(id, "local");
    expect(binding(id).quotaResume).toBeUndefined();
    await tick(100);
    expect(driver.turns).toHaveLength(1);
    expect(binding(id).status).toBe("interrupted");
  });

  it("does not schedule for an ordinary failure or a stop", async () => {
    const id = await startSession();
    end(1, { status: "failed", reason: "boom" });
    await until(() => binding(id).status !== "running");
    await tick(100);
    expect(binding(id).quotaResume).toBeUndefined();
  });

  it("automatically resumes quota-related unknown results but preserves ordinary unknown results", async () => {
    const id = await startSession();
    end(1, { status: "unknown", reason: "Claude Code returned an error result: You've hit your weekly limit", processEnded: "process exited" });
    await until(() => !!binding(id).quotaResume);
    expect(binding(id).status).toBe("interrupted");
    expect(binding(id).turns.at(-1)?.quotaFailure).toBe(true);
    mgr.cancelQuotaResume(id, "test");
    await mgr.sendTurn(id, { idempotencyKey: randomUUID(), prompt: "继续", expectedRevision: binding(id).bindingRevision }, "local");
    await until(() => driver.turns.length === 2);
    end(2, { status: "unknown", reason: "connection lost before receiving the result" });
    await until(() => binding(id).status === "unknown");
    expect(binding(id).quotaResume).toBeUndefined();
  });

  it("backfills a persisted quota unknown on restart without retrying ordinary unknowns", async () => {
    const id = await startSession();
    end(1, { status: "unknown", reason: "connection lost" });
    await until(() => binding(id).status === "unknown");
    mgr.store.updateBinding(id, x => {
      const t = x.turns.at(-1)!;
      t.quotaFailure = true;
      t.statusReason = "Claude Code returned an error result: You've hit your weekly limit";
    });
    mgr.shutdown();
    const again = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver } });
    await again.recovered;
    try {
      expect(again.store.binding(id)?.status).toBe("interrupted");
      expect(again.store.binding(id)?.quotaResume?.turnNo).toBe(1);
      expect(driver.turns).toHaveLength(1);
      const scheduled = again.store.binding(id)!.quotaResume!.scheduledFor;
      again.cancelQuotaResume(id, "human");
      again.shutdown();
      const third = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver } });
      await third.recovered;
      try { expect(third.store.binding(id)?.quotaResume).toBeUndefined(); }
      finally { third.shutdown(); }
      expect(scheduled).toBeTruthy();
    } finally { again.shutdown(); }
  });

  it("is restored from disk after a restart", async () => {
    const id = await startSession();
    limit(1);
    await until(() => !!binding(id).quotaResume);
    const scheduledFor = binding(id).quotaResume!.scheduledFor;
    mgr.shutdown();
    const again = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { codex: driver } });
    await again.recovered;
    try {
      expect(again.store.binding(id)!.quotaResume?.scheduledFor).toBe(scheduledFor);
      expect((again as unknown as { quotaTimers: Map<string, unknown> }).quotaTimers.has(id)).toBe(true);
    } finally { again.shutdown(); }
  });

  it("Antigravity 按模型组排定与复核自动续聊：Gemini 4 Neon 不受满额的 Gemini 4 Argon 拖延", async () => {
    const anti = new FakeDriver("antigravity");
    const baseProbe = anti.probe.bind(anti);
    anti.probe = async () => ({
      ...(await baseProbe()),
      models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", isDefault: true }, { id: "gemini-4-argon", label: "Gemini 4 Argon" }]
    });
    let antiWindows = [
      { group: "Gemini Models", label: "5 小时窗口", usedPercent: 100, resetsAt: new Date(Date.now() + 2 * H).toISOString() },
      { group: "Gemini Models", label: "周窗口", usedPercent: 43, resetsAt: new Date(Date.now() + 120 * H).toISOString() },
      { group: "Gemini 4 Argon", label: "周窗口", usedPercent: 100, resetsAt: new Date(Date.now() + 160 * H).toISOString() }
    ];
    anti.rateLimits = async () => ({ windows: antiWindows, source: "agy CLI /usage (JSON)", sampledAt: new Date().toISOString(), available: true });
    const antiMgr = new RuntimeSessionManager({ dataDir: join(dir, "anti-data"), drivers: { antigravity: anti }, skipRecovery: true });
    antiMgr.updateSettings({ workspaceRoots: [ws] }, "local");
    await antiMgr.probe("antigravity");
    try {
      const { session } = await antiMgr.create({
        idempotencyKey: `ag-${randomUUID()}`, runtimeKind: "antigravity", workspace: ws, title: "ag", prompt: "第一轮",
        model: "gemini-4-neon", confirmedProfileVersion: antiMgr.profile("antigravity")!.checkedAt
      }, "local");
      const id = session.platformSessionId;
      await until(() => anti.turns.length === 1);
      anti.fingerprints.set(anti.turns[0]!.nativeId, "s2i1");
      anti.turns[0]!.finish({
        status: "failed", code: "usageLimitExceeded",
        reason: "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h24m19s.",
        terminalObserved: true
      });
      await until(() => !!antiMgr.store.binding(id)?.quotaResume);
      const q = antiMgr.store.binding(id)!.quotaResume!;
      // 按 Gemini Models 5 小时窗口（约 2h 后）排定，而非 Argon 160h 周限
      expect(q).toMatchObject({ window: "5 小时窗口", known: true, turnNo: 1 });
      expect(Date.parse(q.scheduledFor)).toBeLessThan(Date.now() + 3 * H);
      // 提前恢复：Gemini Models 已恢复，Argon 仍 100% → 必须提前唤醒并复核续聊
      antiWindows = antiWindows.map((w) => w.group === "Gemini Models" && w.label === "5 小时窗口" ? { ...w, usedPercent: 8 } : w);
      await tick(10);
      await antiMgr.refreshRateLimit("antigravity");
      expect(Date.parse(antiMgr.store.binding(id)!.quotaResume!.scheduledFor)).toBeLessThan(Date.now() + 1000);
      await until(() => anti.turns.length === 2, 4000);
      expect(anti.turns[1]!.args.prompt).toBe(QUOTA_RESUME_PROMPT);
    } finally { antiMgr.shutdown(); }
  });
  it("Antigravity 读数有额度但报错要等 52 小时：10 分钟后先重核试发，再次被拒且读数仍矛盾才按报错时间等，并标注不一致", async () => {
    const anti = new FakeDriver("antigravity");
    const baseProbe = anti.probe.bind(anti);
    anti.probe = async () => ({ ...(await baseProbe()), models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", isDefault: true }] });
    const antiWindows = [
      { group: "Gemini Models", label: "5 小时窗口", usedPercent: 0.7, resetsAt: new Date(Date.now() + 5 * H).toISOString() },
      { group: "Gemini Models", label: "周窗口", usedPercent: 0.2, resetsAt: new Date(Date.now() + 168 * H).toISOString() }
    ];
    anti.rateLimits = async () => ({ windows: antiWindows, source: "agy CLI /usage (JSON)", sampledAt: new Date().toISOString(), available: true });
    const antiMgr = new RuntimeSessionManager({ dataDir: join(dir, "anti-mismatch"), drivers: { antigravity: anti }, skipRecovery: true });
    antiMgr.updateSettings({ workspaceRoots: [ws] }, "local");
    await antiMgr.probe("antigravity");
    const reason = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 52h20m46s.";
    const fail = (n: number) => { anti.fingerprints.set(anti.turns[n - 1]!.nativeId, `s${n}i1`); anti.turns[n - 1]!.finish({ status: "failed", code: "usageLimitExceeded", reason, terminalObserved: true }); };
    const dueNow = (id: string) => {
      antiMgr.store.updateBinding(id, x => { x.quotaResume!.scheduledFor = new Date(Date.now() - 1000).toISOString(); }, undefined, { bump: false });
      (antiMgr as unknown as { setQuotaTimer(pid: string, at: number): void }).setQuotaTimer(id, Date.now());
    };
    try {
      const { session } = await antiMgr.create({ idempotencyKey: `ag-${randomUUID()}`, runtimeKind: "antigravity", workspace: ws, title: "ag", prompt: "第一轮", model: "gemini-4-neon", confirmedProfileVersion: antiMgr.profile("antigravity")!.checkedAt }, "local");
      const id = session.platformSessionId;
      await until(() => anti.turns.length === 1);
      fail(1);
      await until(() => !!antiMgr.store.binding(id)?.quotaResume);
      const first = antiMgr.store.binding(id)!.quotaResume!;
      expect(first.mismatch).toMatchObject({ rechecked: false });
      expect(Date.parse(first.scheduledFor)).toBeLessThan(Date.now() + 11 * 60_000);
      expect(Date.parse(first.mismatch!.reportedResetAt)).toBeGreaterThan(Date.now() + 52 * H - 5 * 60_000);
      // 到点：读数仍有额度 → 先试发一次续聊
      dueNow(id);
      await until(() => anti.turns.length === 2, 4000);
      expect(anti.turns[1]!.args.prompt).toBe(QUOTA_RESUME_PROMPT);
      expect(antiMgr.store.binding(id)!.quotaMismatchRechecked).toBe(true);
      // 再次被拒、读数仍矛盾 → 信报错时间
      fail(2);
      await until(() => !!antiMgr.store.binding(id)?.quotaResume);
      const second = antiMgr.store.binding(id)!.quotaResume!;
      expect(second).toMatchObject({ known: true, mismatch: { rechecked: true } });
      expect(Date.parse(second.scheduledFor)).toBeGreaterThan(Date.now() + 52 * H - 5 * 60_000);
      await tick(10);
      await antiMgr.refreshRateLimit("antigravity");
      expect(antiMgr.store.binding(id)!.quotaResume!.scheduledFor).toBe(second.scheduledFor);
      expect(anti.turns).toHaveLength(2); // 持续低读数不能反复绕过服务端报错后的等待
    } finally { antiMgr.shutdown(); }
  });
});

describe("QoderCN 额度用尽：只提示升级 / 充值，不排自动续聊", () => {
  let dir: string, ws: string, mgr: RuntimeSessionManager, driver: FakeDriver;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rt-quota-topup-")); ws = join(dir, "work"); mkdirSync(ws);
    driver = new FakeDriver("qodercn");
    driver.rateLimits = async () => ({
      windows: [{ label: "套餐", usedPercent: 100, resetsAt: new Date(Date.now() + 20 * 24 * H).toISOString() }, { label: "加量", usedPercent: 100, resetsAt: null }],
      source: "fake", sampledAt: new Date().toISOString(), available: true
    });
    mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), drivers: { qodercn: driver }, skipRecovery: true });
    mgr.updateSettings({ workspaceRoots: [ws] }, "local"); await mgr.probe("qodercn");
  });
  afterEach(async () => { mgr.shutdown(); await tick(35); rmSync(dir, { recursive: true, force: true }); });

  it("marks the turn interrupted, keeps the upgrade link, and never schedules a resume", async () => {
    const reason = "QoderCN 额度已用尽：套餐和加量包都没有可用用量了，升级套餐或购买加量包后再重试：https://qoder.com.cn/pricing?client=qoder";
    const { session } = await mgr.create({ idempotencyKey: `q-${randomUUID()}`, runtimeKind: "qodercn", workspace: ws, title: "q", prompt: "第一轮", confirmedProfileVersion: mgr.profile("qodercn")!.checkedAt }, "local");
    const id = session.platformSessionId;
    await until(() => driver.turns.length === 1);
    const t = driver.turns[0]!;
    driver.fingerprints.set(t.nativeId, "fp-1");
    t.finish({ status: "failed", reason, code: "usageLimitExceeded", terminalObserved: true });
    await until(() => mgr.store.binding(id)?.status === "interrupted");
    await tick(150);
    const b = mgr.store.binding(id)!;
    expect(b.quotaResume).toBeUndefined();
    expect(b.turns.at(-1)?.quotaFailure).toBe(true);
    expect(b.statusReason).toContain("https://qoder.com.cn/pricing?client=qoder");
    // 列表照常「被中断」，但不带自动续聊倒计时
    const entry = (await mgr.directory()).entries.find(e => e.id === id)!;
    expect(entry.status).toBe("interrupted");
    expect(entry.quotaResumeNext).toBeUndefined();
    // 额度失败照常记账（运行时配置里的「上次调用额度不足」提示要用）
    expect(mgr.profile("qodercn")?.lastQuotaFailure?.code).toBe("usageLimitExceeded");
    expect(driver.turns).toHaveLength(1);
  });
});
