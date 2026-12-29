import { describe, expect, it } from "vitest";
import { designPolishFingerprint, designPolishProblemLines, isBlockingKind, isPolishUiFile, MAX_POLISH_PROBLEMS, MAX_POLISH_ROUTES, pickPolishRoutes, type DesignPolishProblem } from "../src/design-polish.js";

const problem = (over: Partial<DesignPolishProblem> = {}): DesignPolishProblem => ({ route: "/a", viewport: "phone", theme: "light", state: "initial", kind: "text-overlap", detail: "x 与 y 互相覆盖", where: "h2 × p", ...over });

describe("design polish: pure helpers", () => {
  it("不会把未定位的文件、子应用或被预算截掉的页面退回主应用首页", () => {
    expect(pickPolishRoutes(["apps/policy-book/styles.css"], ["/", "/notes"])).toEqual([]);
    expect(pickPolishRoutes(["apps/web/public/unknown.js"], ["/", "/notes"])).toEqual([]);
    expect(pickPolishRoutes(["apps/web/public/notes.js"], ["/notes", "/notes/categories"])).toEqual(["/notes", "/notes/categories"]);
  });
  it("UI files are the ratchet's files plus the main app's HTML entry points", () => {
    for (const p of ["apps/web/public/styles.css", "apps/web/public/app.js", "apps/web/public/index.html", "apps/wrong-book/styles.css"]) expect(isPolishUiFile(p), p).toBe(true);
    for (const p of ["apps/web/src/server.ts", "apps/web/public/sub/x.html", "apps/web/public/i18n-en.js", "apps/web/public/sw.js", "apps/homebrew/src/local-service.mjs", "apps/homebrew/test/cli.test.mjs", "apps/mobile-web/build.mjs", "docs/design/ui-principles.md", "README.md"]) expect(isPolishUiFile(p), p).toBe(false);
    for (const p of ["apps/mobile-web/src/page.js", "apps/homebrew/web/setup.js"]) expect(isPolishUiFile(p), p).toBe(true);
  });

  it("only blocking kinds trigger a fix request; tap-target / small-font / double-back are record-only", () => {
    for (const k of ["script-error", "console-error", "image-broken", "h-scroll", "text-clipped", "text-overlap"]) expect(isBlockingKind(k), k).toBe(true);
    for (const k of ["tap-target", "small-font", "double-back"]) expect(isBlockingKind(k), k).toBe(false);
  });

  it("routes: a changed file maps to the route whose first segment it is named after; global files retain all required routes", () => {
    const routes = ["/", "/open-source-release", "/open-source-release/flow", "/notes", "/settings"];
    expect(pickPolishRoutes(["apps/web/public/open-source-release.js", "apps/web/public/open-source-release.css"], routes)).toEqual(["/open-source-release", "/open-source-release/flow"]);
    expect(pickPolishRoutes(["apps/web/public/notes-edit.js"], routes)).toEqual([]);
    expect(pickPolishRoutes(["apps/web/public/styles.css"], routes)).toEqual(["/", "/notes", "/open-source-release"]);
    expect(pickPolishRoutes(["apps/web/public/open-source-releaser.js"], routes)).toEqual([]);
  });

  it("routes are capped", () => {
    const routes = ["/a", "/b", "/c", "/d", "/e"];
    const picked = pickPolishRoutes(routes.map((r) => `apps/web/public/${r.slice(1)}.js`), routes);
    expect(picked).toHaveLength(MAX_POLISH_ROUTES);
  });

  it("fingerprint is stable under ordering and changes with any file content", () => {
    const a = [{ path: "a.css", blob: "1" }, { path: "b.js", blob: "2" }];
    expect(designPolishFingerprint(a)).toBe(designPolishFingerprint([...a].reverse()));
    expect(designPolishFingerprint(a)).not.toBe(designPolishFingerprint([{ path: "a.css", blob: "1" }, { path: "b.js", blob: "3" }]));
    expect(designPolishFingerprint(a)).not.toBe(designPolishFingerprint([{ path: "a.css", blob: "1" }]));
  });

  it("problem lines merge the same problem across combinations and carry route, element and where it shows up", () => {
    const lines = designPolishProblemLines([problem(), problem({ viewport: "pc", theme: "dark" }), problem({ kind: "h-scroll", detail: "页面比屏幕宽 20px", where: "div.card" })]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("#/a");
    expect(lines[0]).toContain("文字互相重叠");
    expect(lines[0]).toContain("手机浅色首屏、PC夜间首屏");
    expect(lines[1]).toContain("手机出现横向滚动");
  });

  it("problem lines are capped", () => {
    const many = Array.from({ length: MAX_POLISH_PROBLEMS + 3 }, (_, i) => problem({ where: `el${i}` }));
    const lines = designPolishProblemLines(many);
    expect(lines).toHaveLength(MAX_POLISH_PROBLEMS + 1);
    expect(lines.at(-1)).toContain("另有 3 类");
  });
});

import { designPolishLedgerEntries, keepPassedEntries } from "../src/design-polish.js";
// @ts-expect-error 宿主脚本是纯 mjs，没有类型声明
import { isPolishUiFile as gateIsUi, pickRoutes as gatePickRoutes } from "../../../scripts/design-polish-gate.mjs";

describe("design polish: P2 门禁与 TS 口径一致 / 台账记录", () => {
  it("门禁脚本的界面文件判定、路由挑选与这里一致（两份实现不许悄悄分叉）", () => {
    const paths = ["apps/web/public/styles.css", "apps/web/public/app.js", "apps/web/public/index.html", "apps/web/public/sub/x.html", "apps/wrong-book/styles.css", "apps/web/src/server.ts", "apps/homebrew/src/local-service.mjs", "apps/word-detective/test/content.test.ts", "apps/word-detective/build.mjs", "apps/web/public/i18n-en.js", "apps/mobile-web/src/page.js", "docs/design/README.md", "apps/web/public/img/a.png"];
    for (const p of paths) expect(gateIsUi(p), p).toBe(isPolishUiFile(p));
    const routes = ["/", "/open-source-release", "/open-source-release/flow", "/notes", "/settings"];
    for (const files of [["apps/web/public/open-source-release.js"], ["apps/web/public/styles.css"], ["apps/web/public/notes-edit.js", "apps/web/public/settings.js"], ["apps/web/public/open-source-releaser.js"]])
      expect(gatePickRoutes(files, routes, MAX_POLISH_ROUTES), files.join()).toEqual(pickPolishRoutes(files, routes));
  });

  it("台账：每个改过的文件一条，结论与整次检查一致；失败带第一条问题，没检查成带原因", () => {
    const files = [{ path: "a.css", blob: "1" }, { path: "b.js", blob: "2" }];
    const passed = designPolishLedgerEntries({ files, result: { status: "passed", problems: [], fileResults: files.map(f => ({path:f.path, status:"passed", targets:[{appId:"heji-web",route:"/a"}]})) }, at: "t", session: "s1" });
    expect(passed.map((e) => [e.path, e.blob, e.status, e.session])).toEqual([["a.css", "1", "passed", "s1"], ["b.js", "2", "passed", "s1"]]);
    expect(passed[0]).not.toHaveProperty("summary");
    const failed = designPolishLedgerEntries({ files, result: { status: "failed", problems: [problem()] }, at: "t" });
    expect(failed[0]!.status).toBe("failed");
    expect(failed[0]!.summary).toContain("文字互相重叠");
    const skipped = designPolishLedgerEntries({ files, result: { status: "skipped", problems: [], reason: "预览起不来" }, at: "t" });
    expect(skipped[0]).toMatchObject({ status: "skipped", summary: "预览起不来" });
  });

  it("台账：同一份内容已经通过过，「没检查成」不覆盖它；失败照常覆盖", () => {
    const entry = (path: string, blob: string, status: "passed" | "failed" | "skipped") => ({ v: 1 as const, coverageVersion: 2, targets: [{ appId: "heji-web", route: "/" }], path, blob, status, at: "t", source: "turn-end" as const });
    const existing = [entry("styles.css", "1", "passed"), entry("a.css", "1", "failed")];
    expect(keepPassedEntries([entry("styles.css", "1", "skipped")], existing)).toEqual([]);
    expect(keepPassedEntries([entry("styles.css", "2", "skipped")], existing).map(e => e.blob)).toEqual(["2"]);   // 内容变了就没通过过
    expect(keepPassedEntries([entry("styles.css", "1", "failed")], existing).map(e => e.status)).toEqual(["failed"]);
    expect(keepPassedEntries([entry("a.css", "1", "skipped")], existing).map(e => e.status)).toEqual(["skipped"]);
    expect(keepPassedEntries([entry("styles.css", "1", "passed")], existing).map(e => e.status)).toEqual(["passed"]);
  });
});

it('回合末逐文件记账：同一批的抽样范围和完整范围必须分别保留', () => {
  const files = [{ path: 'app.js', blob: '1' }, { path: 'notes.js', blob: '2' }];
  const fileResults = files.map(({ path }, i) => ({ path, status: 'passed' as const, scope: i ? 'full' as const : 'sample' as const, targets: [{ appId: 'heji-web', route: '/notes' }] }));
  const rows = designPolishLedgerEntries({ files, result: { status: 'passed', problems: [], fileResults }, at: 't' });
  expect(rows.map(r => r.scope)).toEqual(['sample', 'full']);
});
