import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { appendDesignDriftEvent, bjDate, designDriftEvent, readDesignDriftEvents, summarizeDesignDrift } from "../src/design-drift-stats.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "design-drift-stats-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const problem = (file: string, rule: string) => ({ file, rule });

it("只在有违规或补救链复查时记录事件，并带上规则与文件的计数", () => {
  expect(designDriftEvent({ problems: [], changed: ["a.css"], attempt: 0 })).toBeNull();
  const hit = designDriftEvent({ problems: [problem("apps/web/public/a.js", "color-literal"), problem("apps/web/public/a.js", "color-literal"), problem("apps/web/public/styles.css", "radius-px")], changed: [], attempt: 0, session: "rt-1", turnNo: 3 })!;
  expect(hit).toMatchObject({ kind: "hit", count: 3, attempt: 0, session: "rt-1", turnNo: 3 });
  expect(hit.rules).toEqual([{ rule: "color-literal", count: 2 }, { rule: "radius-px", count: 1 }]);
  expect(hit.files).toEqual([{ file: "apps/web/public/a.js", count: 2 }, { file: "apps/web/public/styles.css", count: 1 }]);
  const cleared = designDriftEvent({ problems: [], changed: ["a.css"], attempt: 1 })!;
  expect(cleared).toMatchObject({ kind: "cleared", count: 0, rules: [], files: [] });
});

it("写入与读取按北京时间分天，坏行与非当天的文件都不算", () => {
  const dir = tmp();
  expect(appendDesignDriftEvent(dir, designDriftEvent({ problems: [problem("apps/web/public/a.js", "color-literal")], changed: [], attempt: 0, now: new Date("2026-12-04T02:00:00Z") })!)).toBe(true);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "2026-01-01.jsonl"), "{not json}\n\n", "utf8");
  const now = new Date("2026-12-04T12:00:00Z");
  const events = readDesignDriftEvents(dir, 14, now);
  expect(events).toHaveLength(1);
  expect(events[0]!.kind).toBe("hit");
  expect(bjDate(new Date("2026-12-04T02:00:00Z"))).toBe("2026-12-04");
  expect(readDesignDriftEvents(dir, 14, new Date("2027-03-01T00:00:00Z"))).toHaveLength(0);
});

it("汇总命中、违规处数、改好次数、规则 / 文件排行与按天分布", () => {
  const dir = tmp();
  const at = (iso: string) => new Date(iso);
  appendDesignDriftEvent(dir, designDriftEvent({ problems: [problem("apps/web/public/notes.js", "color-literal"), problem("apps/web/public/notes.js", "color-literal")], changed: [], attempt: 0, now: at("2026-12-03T10:00:00Z"), session: "rt-1" })!);
  appendDesignDriftEvent(dir, designDriftEvent({ problems: [], changed: [], attempt: 1, now: at("2026-12-03T10:05:00Z"), session: "rt-1" })!);
  appendDesignDriftEvent(dir, designDriftEvent({ problems: [problem("apps/web/public/app.js", "radius-px")], changed: [], attempt: 0, now: at("2026-12-04T10:00:00Z"), session: "rt-2" })!);
  const summary = summarizeDesignDrift(readDesignDriftEvents(dir, 14, at("2026-12-04T12:00:00Z")), 14);
  expect(summary).toMatchObject({ hits: 2, violations: 3, cleared: 1, sessions: 2, days: 14 });
  expect(summary.byRule).toEqual([{ rule: "color-literal", count: 2 }, { rule: "radius-px", count: 1 }]);
  expect(summary.byFile).toEqual([{ file: "apps/web/public/notes.js", count: 2 }, { file: "apps/web/public/app.js", count: 1 }]);
  expect(summary.byDay).toEqual([{ date: "2026-12-03", count: 2 }, { date: "2026-12-04", count: 1 }]);
  expect(summary.lastAt).toBeTruthy();
});

it("目录不存在时返回空汇总，不抛错", () => {
  const summary = summarizeDesignDrift(readDesignDriftEvents(join(tmp(), "missing"), 14), 14);
  expect(summary).toMatchObject({ hits: 0, violations: 0, cleared: 0, sessions: 0, byRule: [], byFile: [], lastAt: null });
});
