import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { mergeEvent, RuntimeStore } from "../src/store.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
it("preserves Qoder credit samples across refresh, renewal and restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-credits-")); dirs.push(dir);
  const store = new RuntimeStore(dir);
  const sample = (usedPercent: number, sampledAt: string, resetsAt = "2026-12-04T16:00:00Z") => ({
    identityScopeId: "qoder-account", runtimeKind: "qodercn" as const, available: true,
    source: "test", sampledAt, windows: [{ label: "套餐", usedPercent, resetsAt }]
  });
  store.saveRateLimit(sample(25, "2026-12-01T01:00:00Z"));
  store.saveRateLimit(sample(50, "2026-12-02T01:00:00Z"));
  store.saveRateLimit(sample(0, "2026-12-05T01:00:00Z", "2027-01-04T16:00:00Z"));
  const rows = new RuntimeStore(dir).creditSamples();
  expect(rows.some(s => s.windows[0]?.usedPercent === 25)).toBe(true);
  expect(rows.some(s => s.windows[0]?.usedPercent === 50)).toBe(true);
  expect(rows.at(-1)?.windows[0]?.usedPercent).toBe(0);
});
it("keeps a legacy Qoder quota snapshot when the first refresh fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-credits-failed-")); dirs.push(dir);
  const store = new RuntimeStore(dir);
  const legacy = { identityScopeId: "qoder", runtimeKind: "qodercn" as const, available: true,
    sampledAt: "2026-12-02T01:00:00Z", source: "test",
    windows: [{ label: "套餐", usedPercent: 50, resetsAt: "2026-12-04T16:00:00Z" }] };
  writeFileSync(join(store.dir, "rate-limits.json"), JSON.stringify({ qoder: legacy }));
  store.saveRateLimit({ ...legacy, available: false, windows: [], sampledAt: "2026-12-03T01:00:00Z" });
  expect(new RuntimeStore(dir).creditSamples()).toContainEqual(legacy);
});
it("loads legacy history without losing settings and keeps Pi history unauthorized", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-legacy-")); dirs.push(dir);
  const store = new RuntimeStore(dir);
  writeFileSync(join(store.dir, "settings.json"), JSON.stringify({
    workspaceRoots: ["/tmp"], publicControl: true,
    history: { codex: { enabled: true, roots: ["/tmp"], originators: ["Codex Desktop"] }, "claude-code": { enabled: false, roots: [] } }
  }));
  expect(store.settings()).toMatchObject({
    workspaceRoots: ["/tmp"], publicControl: true,
    history: { pi: { enabled: false, roots: [] }, codex: { enabled: true, roots: ["/tmp"], originators: ["Codex Desktop"] } }
  });
});
it("removes only retired choices from saved preferences and falls back to defaults for emptied lists", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-legacy-prefs-")); dirs.push(dir);
  const store = new RuntimeStore(dir);
  const file = join(store.dir, "settings.json");
  const prefs = { version: 1, lastRuntimeKind: "pi", drafts: {}, runtimePriority: ["claude-code"] };
  writeFileSync(file, JSON.stringify({ newSessionPreferences: { ...prefs, disabledRuntimes: ["claude-code"] } }));
  expect(store.settings().newSessionPreferences).toEqual({ version: 1, lastRuntimeKind: "pi", drafts: {} });
  // 未知值仍交给原有校验处理，不能借旧配置兼容静默放行。
  writeFileSync(file, JSON.stringify({ newSessionPreferences: { ...prefs, disabledRuntimes: ["unknown", "claude-code"] } }));
  expect(store.settings().newSessionPreferences?.disabledRuntimes).toEqual(["unknown"]);
});
it("completes partial legacy history entries instead of dropping default roots", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-partial-")); dirs.push(dir);
  const store = new RuntimeStore(dir);
  writeFileSync(join(store.dir, "settings.json"), JSON.stringify({ history: { codex: { enabled: true } } }));
  expect(store.settings().history.codex).toEqual({ enabled: true, roots: [] });
});

/** 平台回显 + 原生投影回读共用 key：source=platform 不能被覆盖（公共记忆即时通道按它取本轮用户原话）。 */
const userEvent = (source: "platform" | "stream" | "history", text = "记住，不要直接给我apk包，直接发布") =>
  ({ key: "user:msg-1", kind: "message" as const, role: "user" as const, text, source, parserVersion: "v", availability: "recorded" as const, recordedAt: new Date().toISOString(), occurredAt: new Date().toISOString(), turnNo: 1 });
it("keeps source=platform when the native projection re-reads the same user message", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-platform-source-")); dirs.push(dir);
  const store = new RuntimeStore(dir);
  store.upsertEvent("s1", userEvent("platform"));
  store.upsertEvent("s1", userEvent("stream"));
  expect(store.events("s1").filter(e => e.key === "user:msg-1")).toMatchObject([{ source: "platform", text: "记住，不要直接给我apk包，直接发布", turnNo: 1 }]);
});
it("keeps source=platform after reload no matter which of the duplicate records landed last", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-platform-reload-")); dirs.push(dir);
  const store = new RuntimeStore(dir);
  store.upsertEvent("s1", userEvent("platform")); store.upsertEvent("s1", userEvent("stream"));   // 平台先落盘、回读后落盘（线上顺序）
  expect(new RuntimeStore(dir).events("s1").find(e => e.key === "user:msg-1")?.source).toBe("platform");
  writeFileSync(join(store.dir, "events", "s2.jsonl"), [userEvent("stream"), userEvent("platform")].map(e => JSON.stringify({ ...e, seq: 1 })).join("\n") + "\n");
  expect(new RuntimeStore(dir).events("s2").find(e => e.key === "user:msg-1")?.source).toBe("platform");
});
it("mergeEvent still takes text and attachments from the native re-read while keeping the platform source", () => {
  const old = { ...userEvent("platform"), seq: 3, attachments: [{ attachmentId: "a1" }] as never };
  const merged = mergeEvent(old, { ...userEvent("history"), text: "记住，不要直接给我apk包，直接发布\n[image]" });
  expect(merged).toMatchObject({ source: "platform", seq: 3, text: "记住，不要直接给我apk包，直接发布" });
  expect(merged.attachments).toEqual(old.attachments);
});
it("drops legacy Pi compaction notice rows (raw event names) but keeps the new compaction card", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-cmp-legacy-")); dirs.push(dir);
  const store = new RuntimeStore(dir);
  mkdirSync(join(store.dir, "events"), { recursive: true });
  writeFileSync(join(store.dir, "events", "s1.jsonl"), [
    { key: "pi:notice:msg-1:compaction_start", seq: 3, turnNo: 2, kind: "compaction", text: "compaction_start" },
    { key: "pi:notice:msg-1:compaction_end", seq: 4, turnNo: 2, kind: "compaction", text: "compaction_end" },
    // 真正的压缩卡（不带 phase 之外的旧通知）与其它通知都要留着
    { key: "pi:compaction:1", seq: 5, turnNo: 2, kind: "compaction", text: "上下文已压缩", compaction: { phase: "end", tokensBefore: 300000 } },
    { key: "pi:notice:msg-1:auto_retry_start", seq: 6, turnNo: 2, kind: "notice", text: "auto_retry_start" }
  ].map((e) => JSON.stringify(e)).join("\n") + "\n");
  expect(store.events("s1").map((e) => e.key)).toEqual(["pi:compaction:1", "pi:notice:msg-1:auto_retry_start"]);
});
