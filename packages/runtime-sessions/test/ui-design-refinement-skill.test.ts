/**
 * 平台技能「界面打磨」（v2 轻量化版）端到端测试：
 *   1. SKILL.md 符合平台加载契约，支持已有应用与从零新建应用，不含旧重型官僚流程；
 *   2. 独立 HTML/CSS 原型引擎 preview.mjs（多端视口切换、自然滚动、浅/夜切换、本地 CSS 与用户附件图片自动内联、拒绝外链、本机预览）；
 *   3. 轻量风格系统 style.mjs（read / init 新建应用 / sync 同步真实 CSS 亮暗变量 / audit 扫描硬编码色值）；
 *   4. 目标识别与演示夹具（resolve-target 支持 ring-toss 与 --new；fixtures.mjs 注入脱敏会话与待办；start-target 静态托管）；
 *   5. 轻量体检（review 只读保护）与代码落地验收（deliver 改前/改后对比 + 精确回滚保护后续改动）。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { Script } from "node:vm";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listPlatformSkills, PLATFORM_SKILLS_ROOT } from "../src/platform-skills.js";

const REPO = join(PLATFORM_SKILLS_ROOT, "../..");
const SKILL = join(PLATFORM_SKILLS_ROOT, "ui-design-refinement");
const script = (name: string) => join(SKILL, "scripts", name);
const RUN = "ui-20261124-1900-v2ok";
const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

describe("ui-design-refinement v2 skill definition & targets", () => {
  it("loads cleanly via platform-skills and supports both existing and brand-new apps", () => {
    const info = listPlatformSkills().find((s) => s.id === "ui-design-refinement");
    expect(info).toBeDefined();
    expect(info!.name).toBe("界面打磨");
    expect(info!.description).toContain("从零新建");
    const md = readFileSync(join(SKILL, "SKILL.md"), "utf8");
    expect(md.length).toBeLessThan(6000);
    expect(md).toContain("references/target-resolution.md");
    expect(md).toContain("拿到唯一应用（`status=resolved`）前不得改文件");
    const targetGuide = readFileSync(join(SKILL, "references/target-resolution.md"), "utf8");
    expect(targetGuide).toContain('resolve-target.mjs --cwd "$PWD" --app heji-web');
    expect(targetGuide).toContain("retryHint");
    expect(targetGuide).toContain("--new <appId>");
    expect(md).toContain("三步自然闭环");
    expect(md).toContain("低保真至少 3 个不同方向");
    const guide = readFileSync(join(SKILL, "references/prototype.md"), "utf8");
    const example = JSON.parse(guide.split("```json")[1]!.split("```")[0]!);
    expect(example.directions.length).toBeGreaterThanOrEqual(3);
    expect(md).toContain("preview.mjs");
    expect(md).toContain("style.mjs");
    expect(md).toContain("design-tokens.css");
    expect(md).toContain("references/deep-inspection.md");
    expect(existsSync(join(SKILL, "references/deep-inspection.md"))).toBe(true);
    expect(md).not.toContain("handbook.json");
    expect(md).not.toContain("to-proposal");
  });

  it("registers all apps including ring-toss, policy-book, position-guard and every registered app has lightweight .design files", () => {
    const targets = JSON.parse(readFileSync(join(SKILL, "targets.json"), "utf8")).targets as Array<{ appId: string; workspace: string }>;
    const ids = targets.map((t) => t.appId);
    for (const expected of ["heji-web", "word-detective", "pet-math-game", "ring-toss", "challenge-island", "wrong-book", "policy-book", "position-guard"]) {
      expect(ids).toContain(expected);
      const t = targets.find((x) => x.appId === expected)!;
      expect(existsSync(join(REPO, t.workspace, ".design/design-tokens.css")), `${expected} tokens`).toBe(true);
      expect(existsSync(join(REPO, t.workspace, ".design/design-system.md")), `${expected} system md`).toBe(true);
    }
  });

  it("resolve-target handles existing apps, ring-toss, ambiguous repo root, and --new brand-new apps", () => {
    const r1 = spawnSync("node", [script("resolve-target.mjs"), "--app", "ring-toss", "--cwd", REPO], { encoding: "utf8" });
    expect(r1.status, r1.stderr).toBe(0);
    expect(JSON.parse(r1.stdout).appId).toBe("ring-toss");

    const rNew = spawnSync("node", [script("resolve-target.mjs"), "--new", "family-recipe", "--name", "家庭食谱本", "--cwd", REPO], { encoding: "utf8" });
    expect(rNew.status, rNew.stderr).toBe(0);
    const parsed = JSON.parse(rNew.stdout);
    expect(parsed.status).toBe("new");
    expect(parsed.target.workspace).toBe("apps/family-recipe");
    expect(parsed.target.name).toBe("家庭食谱本");

    // 运行测试的 linked worktree 可能只改了一款应用，属于可唯一推断的场景。独立构造无改动的仓库根。
    const emptyRepo = mkdtempSync(join(tmpdir(), "ui-ambiguous-"));
    try {
      execFileSync("git", ["init", "-q", emptyRepo]);
      const rAmb = spawnSync("node", [script("resolve-target.mjs"), "--cwd", emptyRepo], { encoding: "utf8" });
      expect(rAmb.status, rAmb.stderr).toBe(5);
      expect(JSON.parse(rAmb.stdout).status).toBe("ambiguous");
    } finally {
      rmSync(emptyRepo, { recursive: true, force: true });
    }
  });
});

describe("preview.mjs: standalone HTML/CSS multi-viewport prototype bundler", () => {
  let repo: string, runs: string;
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8" });
  const runPreview = (args: string[]) => spawnSync("node", [script("preview.mjs"), ...args, "--runs-dir", runs], { cwd: repo, encoding: "utf8" });

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "ui-proto-repo-")); runs = mkdtempSync(join(tmpdir(), "ui-proto-runs-"));
    const skill = join(repo, "skills/platform/ui-design-refinement");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "targets.json"), readFileSync(join(SKILL, "targets.json")));
    git("init", "-q", "-b", "main"); writeFileSync(join(repo, "README.md"), "ok\n"); git("add", "-A"); git("commit", "-q", "-m", "init");
  });
  afterEach(() => { rmSync(repo, { recursive: true, force: true }); rmSync(runs, { recursive: true, force: true }); });

  it("bundles independent HTML screens, inlines local CSS and attached user images, supports desktop/mobile & theme switch", () => {
    const proto = join(runs, "proto");
    const uploads = join(runs, "user-uploads");
    mkdirSync(proto, { recursive: true }); mkdirSync(uploads, { recursive: true });
    const brandLogo = join(uploads, "new-logo.png");
    writeFileSync(brandLogo, PNG_1X1);
    writeFileSync(join(proto, "tokens.css"), ":root{--accent:#c85a2b;--bg:#faf6ef}:root[data-theme='dark']{--bg:#161412}");
    writeFileSync(join(proto, "dir-a.html"), `<!doctype html><html><head><link rel="stylesheet" href="tokens.css"></head><body><img src="${brandLogo}" alt="logo"><main style="height:1600px">长页面自然滚动内容</main></body></html>`);
    writeFileSync(join(proto, "dir-b.html"), "<!doctype html><html><body><h1>方向 B</h1></body></html>");
    writeFileSync(join(proto, "manifest.json"), JSON.stringify({
      appId: "family-recipe", appName: "家庭食谱本", title: "首页视觉方案", requirement: "暖纸感，同时支持手机和桌面", sketchDirectionRequest: "只要两个方向",
      recommendation: "A", viewports: ["mobile", "desktop"], themes: ["light", "dark"],
      directions: [
        { id: "A", name: "暖纸编辑风", tagline: "大留白、清晰排版", highlights: ["自然上下滚动", "直接使用用户上传的新 Logo"], screens: [{ id: "home", label: "首页", file: "dir-a.html" }] },
        { id: "B", name: "日历清单风", tagline: "按周排布", screens: [{ id: "home", label: "首页", file: "dir-b.html" }] }
      ]
    }));

    const r = runPreview(["build", "--run", RUN, "--manifest", join(proto, "manifest.json")]);
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as { previewHtml: string; inlinedAssetCount: number; viewports: string[]; themes: string[] };
    expect(out.inlinedAssetCount).toBe(2); // tokens.css + new-logo.png
    expect(out.viewports).toEqual(["mobile", "desktop"]);
    expect(out.themes).toEqual(["light", "dark"]);

    const html = readFileSync(out.previewHtml, "utf8");
    expect(html).toContain('<meta name="pi-ui-preview"');
    expect(html).toContain("data:image/png;base64,"); // 用户上传的新 Logo 已内联上屏
    expect(html).toContain("--accent:#c85a2b");       // 本地 CSS 已内联
    expect(html).toContain("手机 390×844");
    expect(html).toContain("桌面 1280×800");
    expect(html).not.toMatch(/--accent\s*:\s*#534ab7/); // 不使用旧骨架主色；其他宿主 token 可合法包含此色
    expect(git("status", "--porcelain")).toBe("");    // 预览产物不污染 git 工作区
  });

  it("keeps the demo canvas fullscreen and all preview tools in a closed, dismissible floating panel", () => {
    const proto = join(runs, "proto-floating");
    mkdirSync(proto, { recursive: true });
    writeFileSync(join(proto, "a.html"), "<!doctype html><html><body><h1>稿件正文</h1></body></html>");
    writeFileSync(join(proto, "manifest.json"), JSON.stringify({
      appId: "heji-web", title: "全屏看稿", requirement: "移除固定栏，按需展开工具", fidelity: "hifi",
      directions: [{ id: "A", name: "聚焦", screens: [{ id: "home", label: "首页", file: "a.html" }] }]
    }));
    const result = runPreview(["build", "--run", RUN, "--manifest", join(proto, "manifest.json")]);
    expect(result.status, result.stderr).toBe(0);
    const html = readFileSync(JSON.parse(result.stdout).previewHtml, "utf8");
    const body = html.slice(html.indexOf("<body>"), html.indexOf("<script>", html.indexOf("<body>")));
    expect(body).not.toMatch(/<(header|footer|aside)\b/);
    expect(body).not.toContain("fidelity-strip");
    expect(body).toContain('id="float-trigger"');
    expect(body).toContain('popovertarget="preview-panel"');
    expect(body).toContain('id="preview-panel" class="float-panel" popover');
    expect(body).not.toContain('popover="manual"'); // Esc / 外部点击原生收起
    expect(body).toContain('popovertargetaction="hide"');
    expect(body).toContain('id="info-bar" class="info-bar" hidden');
    expect(body).toContain('aria-expanded="false" aria-controls="info-bar"');
    expect(body.indexOf('id="frame"')).toBeLessThan(body.indexOf('id="preview-panel"'));
    for (const id of ["dir-seg", "screen-seg", "vp-seg", "theme-btn", "marks-btn", "cmp-btn"]) {
      expect(body.indexOf(`id="${id}"`)).toBeGreaterThan(body.indexOf('id="preview-panel"'));
    }
    expect(() => new Script(html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>")))).not.toThrow();
    expect(html).toContain("closeTools()");
    expect(html).toContain('frame.contentDocument?.addEventListener("pointerdown"');
    expect(html).toContain("document.activeElement === frame");
    expect(html).toContain("height:100dvh");
    expect(html).toContain("env(safe-area-inset-bottom)");
  });

  it("draft.mjs marks this round's changes and wires hold-to-compare against the previous draft", () => {
    const proto = join(runs, "proto-upgrade");
    mkdirSync(proto, { recursive: true });
    const manifest = { appId: "heji-web", appName: "Heji 主界面", title: "顶栏微调", requirement: "更清爽", sketchDirectionRequest: "只要一个方案", viewports: ["mobile"], themes: ["light"],
      directions: [{ id: "A", name: "克制风", screens: [{ id: "home", label: "首页", file: "a.html" }] }] };
    writeFileSync(join(proto, "manifest.json"), JSON.stringify(manifest));
    writeFileSync(join(proto, "a.html"), "<!doctype html><html><body><h1>第一版顶栏</h1></body></html>");
    const first = spawnSync("node", [script("draft.mjs"), "--manifest", join(proto, "manifest.json"), "--run", RUN, "--no-serve", "--runs-dir", runs], { cwd: repo, encoding: "utf8" });
    expect(first.status, first.stderr).toBe(0);
    const firstOut = JSON.parse(first.stdout);
    expect(firstOut.changeCount).toBe(0);
    expect(firstOut.baseline).toBeNull();                 // 全新稿子不做前后对比
    expect(firstOut.previewPath).toBe(`.ui-refinement-runs/${RUN}/preview.html`);

    // 第二版：给改过的元素加 data-changed，自动认上一版做对比
    const RUN2 = "ui-20261124-1905-v2up";
    writeFileSync(join(proto, "a.html"), '<!doctype html><html><body><nav data-changed="顶栏高度 56→48"><h1>第二版顶栏</h1></nav></body></html>');
    const second = spawnSync("node", [script("draft.mjs"), "--manifest", join(proto, "manifest.json"), "--run", RUN2, "--no-serve", "--runs-dir", runs], { cwd: repo, encoding: "utf8" });
    expect(second.status, second.stderr).toBe(0);
    const secondOut = JSON.parse(second.stdout);
    expect(secondOut.changeCount).toBe(1);
    expect(secondOut.baseline.runId).toBe(RUN);
    const html = readFileSync(join(repo, ".ui-refinement-runs", RUN2, "preview.html"), "utf8");
    expect(html).toContain("按住看上一版");
    expect(html).toContain("第一版顶栏");                 // 上一版屏已内嵌，可按住对比
    expect(html).toContain("顶栏高度 56→48");             // 改动说明进了标记臂
    expect(html).toContain("pi-ui-marks");               // 标记开关桥接
    const meta = JSON.parse(readFileSync(join(repo, ".ui-refinement-runs", RUN2, "preview.json"), "utf8"));
    expect(meta.schemaVersion).toBe(3);
    expect(meta.changeCount).toBe(1);
    expect(meta.baseline.runId).toBe(RUN);
    expect(meta.directions[0].screens[0].changes).toEqual(["顶栏高度 56→48"]);

    // 升级稿不打改动标记 → 直接拦住，不产生可交付的稿子
    writeFileSync(join(proto, "a.html"), "<!doctype html><html><body><h1>第三版顶栏</h1></body></html>");
    const third = spawnSync("node", [script("draft.mjs"), "--manifest", join(proto, "manifest.json"), "--run", "ui-20261124-1910-v3up", "--no-serve", "--runs-dir", runs], { cwd: repo, encoding: "utf8" });
    expect(third.status).toBe(2);
    expect(JSON.parse(third.stdout).problems.join(" ")).toContain("data-changed");
    expect(git("status", "--porcelain")).toBe("");      // 改动标记与屏快照不污染 git 工作区
  });

  it("draft.mjs defaults to a sketch draft labelled 低保真; hifi drafts are labelled 高保真 too", () => {
    const proto = join(runs, "proto-fidelity");
    mkdirSync(proto, { recursive: true });
    writeFileSync(join(proto, "a.html"), "<!doctype html><html><body><h1>结构示意</h1></body></html>");
    const base = { appId: "family-recipe", appName: "家庭食谱本", title: "首页结构", requirement: "先定结构", viewports: ["mobile"], themes: ["light"],
      directions: [{ id: "A", name: "单列", screens: [{ id: "home", label: "首页", file: "a.html" }] }] };
    const run = (manifest: Record<string, unknown>, runId: string) => {
      writeFileSync(join(proto, "manifest.json"), JSON.stringify(manifest));
      return spawnSync("node", [script("draft.mjs"), "--manifest", join(proto, "manifest.json"), "--run", runId, "--no-serve", "--baseline", "none", "--runs-dir", runs], { cwd: repo, encoding: "utf8" });
    };

    const sketch = run({ ...base, sketchDirectionRequest: "只要一个方案" }, "ui-20261209-1200-sk01");
    expect(sketch.status, sketch.stderr).toBe(0);
    expect(JSON.parse(sketch.stdout).fidelity).toBe("sketch");
    const sketchHtml = readFileSync(join(repo, ".ui-refinement-runs", "ui-20261209-1200-sk01", "preview.html"), "utf8");
    expect(sketchHtml).toContain("<title>【低保真】首页结构");
    expect(sketchHtml).toContain('<span class="fidelity-tag" data-fidelity="sketch">低保</span>'); // 浮层按钮常驻标记
    expect(sketchHtml).not.toContain('class="fidelity-strip'); // 不为标记占用画布高度
    expect(sketchHtml).not.toContain("高保真 · 最终稿");
    expect(JSON.parse(readFileSync(join(repo, ".ui-refinement-runs", "ui-20261209-1200-sk01", "preview.json"), "utf8")).fidelity).toBe("sketch");

    const hifi = run({ ...base, fidelity: "hifi" }, "ui-20261209-1201-hf01");
    expect(hifi.status, hifi.stderr).toBe(0);
    const hifiHtml = readFileSync(join(repo, ".ui-refinement-runs", "ui-20261209-1201-hf01", "preview.html"), "utf8");
    expect(hifiHtml).toContain("<title>【高保真】首页结构");
    expect(hifiHtml).toContain('<span class="fidelity-tag" data-fidelity="hifi">高保</span>');
    expect(hifiHtml).not.toContain('class="fidelity-strip');
    expect(hifiHtml).not.toContain("低保真");
    expect(JSON.parse(readFileSync(join(repo, ".ui-refinement-runs", "ui-20261209-1201-hf01", "preview.json"), "utf8")).fidelity).toBe("hifi");

    const bad = run({ ...base, fidelity: "lofi" }, "ui-20261209-1202-bd01");
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("fidelity 只能是 sketch");
  });

  it("高保真 = 最终稿：已有应用的高保真稿只引 token 自己重画、拿字符当图标、没有导出的真实页面，一律不让出稿", async () => {
    // 已登记应用 heji-web 的真实文件：主样式表（站点根路径引用图标）、图标、源码里用过的符号
    mkdirSync(join(repo, "apps/web/public/icons"), { recursive: true });
    mkdirSync(join(repo, "apps/web/.design"), { recursive: true });
    writeFileSync(join(repo, "apps/web/public/styles.css"), '.av{background:url("/icons/robot.svg")}\n');
    writeFileSync(join(repo, "apps/web/public/icons/robot.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    writeFileSync(join(repo, "apps/web/public/app.js"), 'const mark = "✳";\n');
    writeFileSync(join(repo, "apps/web/.design/design-tokens.css"), ":root{--text:#111}\n");
    const proto = join(repo, ".ui-refinement-runs", "proto-hifi");
    mkdirSync(proto, { recursive: true });
    const run = (manifest: Record<string, unknown>, runId: string) => {
      writeFileSync(join(proto, "manifest.json"), JSON.stringify({ appId: "heji-web", appName: "Heji", title: "列表尾", requirement: "额度和最近合成列表尾", fidelity: "hifi", viewports: ["mobile"], themes: ["light"], ...manifest }));
      return spawnSync("node", [script("draft.mjs"), "--manifest", join(proto, "manifest.json"), "--run", runId, "--no-serve", "--baseline", "none"], { cwd: repo, encoding: "utf8" });
    };

    // 反例（2026-12-11 会话「页面信息层级」）：只引 token + 自写 base.css 重画页面，顶栏图标用 ⚙ ▢ 字符
    writeFileSync(join(proto, "base.css"), ".top{display:flex}\n");
    writeFileSync(join(proto, "fake.html"), '<!doctype html><html><head><link rel="stylesheet" href="../../apps/web/.design/design-tokens.css"><link rel="stylesheet" href="base.css"></head><body><div class="top">会话 ⌄ <span>⚙</span> <span>▢ 日程</span></div></body></html>');
    const fake = run({ directions: [{ id: "A", name: "细线分隔", screens: [{ id: "list", label: "改后", file: "fake.html" }] }] }, "ui-20261211-2300-fk01");
    expect(fake.status).not.toBe(0);
    expect(fake.stderr).toContain("没有引用应用真实样式表 apps/web/public/styles.css");
    expect(fake.stderr).toMatch(/符号字符 .*▢/);
    expect(fake.stderr).toContain("缺少从真实页面导出、未改动的「现状」屏");
    expect(existsSync(join(repo, ".ui-refinement-runs", "ui-20261211-2300-fk01", "preview.html"))).toBe(false);

    // 正例：capture-page 导出的真实页面原样当「现状」，复制一份改成改后稿
    const { markRealPage, readRealPageMark } = await import(pathToFileURL(script("lib/fidelity.mjs")).href);
    const realHtml = markRealPage('<!doctype html><html data-theme="light"><head><link rel="stylesheet" href="../../apps/web/public/styles.css"></head><body><i class="av">🛰</i><b>会话</b></body></html>', { appId: "heji-web", route: "#/" });
    writeFileSync(join(proto, "real.html"), realHtml);
    expect(readRealPageMark(realHtml)).toMatchObject({ appId: "heji-web", route: "#/", intact: true });
    const after = realHtml.replace("<b>会话</b>", '<b>会话</b><footer data-changed="额度和最近合成列表尾">✳ 额度</footer>');
    expect(readRealPageMark(after)!.intact).toBe(false); // 改过的屏不再算真实页面
    writeFileSync(join(proto, "after.html"), after);
    const ok = run({ directions: [{ id: "A", name: "细线分隔", screens: [{ id: "before", label: "现状（对照）", file: "real.html" }, { id: "list", label: "改后", file: "after.html" }] }] }, "ui-20261211-2301-ok01");
    expect(ok.status, ok.stderr).toBe(0);
    const meta = JSON.parse(readFileSync(join(repo, ".ui-refinement-runs", "ui-20261211-2301-ok01", "preview.json"), "utf8"));
    expect(meta.realScreens).toEqual(["A/before"]);
    const html = readFileSync(join(repo, ".ui-refinement-runs", "ui-20261211-2301-ok01", "preview.html"), "utf8");
    expect(html).toContain("data:image/svg+xml;base64,"); // 主样式表里站点根路径的图标也内联了
    expect(html).toContain("最终稿：基于真实页面绘制"); // 方案说明写明高保真就是最终稿

    // 应用里还没有这一页：写明原因才免「现状」屏，其余两道照查
    writeFileSync(join(proto, "new.html"), '<!doctype html><html><head><link rel="stylesheet" href="../../apps/web/public/styles.css"></head><body><b>新页面</b></body></html>');
    const fresh = run({ noCurrentPage: "全新的额度详情页，应用里还没有", directions: [{ id: "A", name: "详情", screens: [{ id: "detail", label: "详情", file: "new.html" }] }] }, "ui-20261211-2302-nw01");
    expect(fresh.status, fresh.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(repo, ".ui-refinement-runs", "ui-20261211-2302-nw01", "preview.json"), "utf8")).noCurrentPage).toBe("全新的额度详情页，应用里还没有");
  });

  it("方案是不同方向的新设计，线上现状是按住对比的基线：方案不能是原页面、不能彼此相同，选中方案的标题和副标题进浮层", async () => {
    mkdirSync(join(repo, "apps/web/public"), { recursive: true });
    mkdirSync(join(repo, "apps/web/.design"), { recursive: true });
    writeFileSync(join(repo, "apps/web/public/styles.css"), ".top{display:flex}\n");
    writeFileSync(join(repo, "apps/web/.design/design-tokens.css"), ":root{--text:#111}\n");
    const proto = join(repo, ".ui-refinement-runs", "proto-current");
    mkdirSync(proto, { recursive: true });
    const { markRealPage } = await import(pathToFileURL(script("lib/fidelity.mjs")).href);
    const page = (body: string) => `<!doctype html><html data-theme="light"><head><link rel="stylesheet" href="../../apps/web/public/styles.css"></head><body>${body}</body></html>`;
    const real = markRealPage(page('<b class="top">会话</b>'), { appId: "heji-web", route: "#/" });
    writeFileSync(join(proto, "real.html"), real);
    writeFileSync(join(proto, "a.html"), page('<b class="top" data-changed="顶栏收紧">会话 A</b>'));
    writeFileSync(join(proto, "b.html"), page('<b class="top" data-changed="分组工作台">会话 B</b>'));
    const manifest = (extra: Record<string, unknown>) => ({ appId: "heji-web", appName: "Heji", title: "会话列表", requirement: "换几个方向", fidelity: "hifi", viewports: ["mobile"], themes: ["light"], ...extra });
    const dir = (id: string, name: string, file: string, extra: Record<string, unknown> = {}) => ({ id, name, ...extra, screens: [{ id: "list", label: "会话列表", file }] });
    const run = (m: Record<string, unknown>, runId: string) => {
      writeFileSync(join(proto, "manifest.json"), JSON.stringify(manifest(m)));
      return spawnSync("node", [script("draft.mjs"), "--manifest", join(proto, "manifest.json"), "--run", runId, "--no-serve", "--baseline", "none"], { cwd: repo, encoding: "utf8" });
    };
    const current = [{ id: "list", label: "会话列表（线上现状）", file: "real.html" }];

    // 反例（2026-12-11）：方案 A 就是线上原稿，B 才是对比稿
    const asA = run({ directions: [dir("A", "原稿", "real.html"), dir("B", "新稿", "b.html")] }, "ui-20261211-2310-ra01");
    expect(asA.status).not.toBe(0);
    expect(asA.stderr).toContain("方案 A 的屏全是未改动的线上真实页面");
    expect(asA.stderr).toContain("current");

    // 两个方案内容完全相同、方案 id 叫「现状」都不行
    const same = run({ current, directions: [dir("A", "方向一", "a.html"), dir("B", "方向二", "a.html")] }, "ui-20261211-2311-sm01");
    expect(same.status).not.toBe(0);
    expect(same.stderr).toContain("方案 A 与方案 B 的内容完全相同");
    const named = run({ current, directions: [dir("现状", "线上", "a.html")] }, "ui-20261211-2312-nm01");
    expect(named.status).not.toBe(0);
    expect(named.stderr).toContain("线上现状写在清单的 current 里");

    // 方案和线上现状逐屏一模一样（现状屏被动过一个字也算普通稿屏，用示意图口径验证哈希相等）
    writeFileSync(join(proto, "plain.html"), "<!doctype html><html><body>一样</body></html>");
    const sketch = run({ appId: "family-recipe", fidelity: "sketch", current: [{ id: "list", label: "现状", file: "plain.html" }], directions: [dir("A", "没改", "plain.html")] }, "ui-20261211-2313-id01");
    expect(sketch.status).not.toBe(0);
    expect(sketch.stderr).toContain("方案 A 与线上现状完全一样");

    // 正例：A / B 两个方向 + 线上现状基线
    const ok = run({ current, recommendation: "B", directions: [dir("A", "克制效率风", "a.html", { tagline: "收紧顶栏，突出活跃会话", highlights: ["顶栏减重"] }), dir("B", "分区工作台", "b.html", { tagline: "左侧固定分组", highlights: ["未读置顶"] })] }, "ui-20261211-2314-ok01");
    expect(ok.status, ok.stderr).toBe(0);
    const out = join(repo, ".ui-refinement-runs", "ui-20261211-2314-ok01");
    const meta = JSON.parse(readFileSync(join(out, "preview.json"), "utf8"));
    expect(meta.directions.map((d: { id: string }) => d.id)).toEqual(["A", "B"]);          // 线上现状不是方案
    expect(meta.current).toEqual([expect.objectContaining({ id: "list", label: "会话列表（线上现状）" })]);
    expect(meta.realScreens).toEqual(["现状/list"]);                                         // 看图评审照样拿它当「线上真实页面」
    const screens = JSON.parse(readFileSync(join(out, "screens.json"), "utf8"));
    expect(screens.directions.map((d: { id: string }) => d.id)).toEqual(["A", "B"]);
    expect(screens.current).toEqual([{ id: "list", html: expect.stringContaining("会话") }]);
    const html = readFileSync(join(out, "preview.html"), "utf8");
    expect(html).toContain("线上现状 · ");                                                   // 按住对比的徽标
    expect(html).toContain('"按住看" + target.name');                                          // 浮层按钮：按住看线上现状
    expect(html).toContain('id="plan-card"');                                                // 只展示选中方案的标题和副标题
    expect(html).toContain("plan-tagline")
    expect(html).toContain('id="info-toggle" class="detail-toggle"');                         // 详细说明单独一层
    expect(() => new Script(html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>")))).not.toThrow();
  });

  it("rejects external http(s) assets that break inside the offline preview sandbox", () => {    const proto = join(runs, "proto-ext");
    mkdirSync(proto, { recursive: true });
    writeFileSync(join(proto, "bad.html"), '<!doctype html><html><body><img src="https://example.com/a.png"></body></html>');
    writeFileSync(join(proto, "manifest.json"), JSON.stringify({
      appId: "heji-web", title: "t", requirement: "r",
      directions: [{ id: "A", name: "A", screens: [{ id: "s1", label: "s1", file: "bad.html" }] }]
    }));
    const r = runPreview(["build", "--run", RUN, "--manifest", join(proto, "manifest.json")]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("外链图片");
  });
});

describe("style.mjs: lightweight single-source-of-truth design tokens", () => {
  let repo: string;
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8" });
  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "ui-style-repo-"));
    git("init", "-q", "-b", "main"); writeFileSync(join(repo, "README.md"), "ok\n"); git("add", "-A"); git("commit", "-q", "-m", "init");
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("initializes brand-new app styles, reads tokens, syncs dark/light CSS, and audits hardcoded colors", () => {
    const appDir = join(repo, "apps/family-recipe");
    const init = spawnSync("node", [script("style.mjs"), "init", "--dir", appDir, "--name", "家庭食谱本", "--preset", "warm-paper", "--dark", "--cwd", repo], { encoding: "utf8" });
    expect(init.status, init.stderr).toBe(0);
    expect(existsSync(join(appDir, ".design/design-tokens.css"))).toBe(true);
    expect(existsSync(join(appDir, ".design/design-system.md"))).toBe(true);

    // 写入一份带硬编码颜色的主样式表，测试 audit 与 sync
    writeFileSync(join(appDir, "styles.css"), `:root { --bg: #faf6ef; --accent: #c85a2b; }\n:root[data-theme="dark"] { --bg: #161412; }\n.btn { color: #c85a2b; background: #123456; }\n`);
    const audit = spawnSync("node", [script("style.mjs"), "audit", "--dir", appDir, "--cwd", repo], { encoding: "utf8" });
    expect(audit.status, audit.stderr).toBe(0);
    const auditJson = JSON.parse(audit.stdout);
    expect(auditJson.totalHits).toBe(2);
    expect(auditJson.findings[0].samples[0].suggestToken).toBe("--accent");

    const read = spawnSync("node", [script("style.mjs"), "read", "--app", "heji-web", "--cwd", REPO], { encoding: "utf8" });
    expect(read.status, read.stderr).toBe(0);
    const heji = JSON.parse(read.stdout);
    expect(heji.hasDesignTokens).toBe(true);
    expect(heji.tokenCounts.light).toBeGreaterThan(50);
    expect(heji.tokenCounts.dark).toBeGreaterThan(20);
  });
});

describe("demo fixtures, static target serving, review/deliver reports, and safe rollback", () => {
  let repo: string, runs: string;
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8" });
  const node = (file: string, args: string[]) => spawnSync("node", [script(file), ...args, "--runs-dir", runs], { cwd: repo, encoding: "utf8" });

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "ui-flow-repo-")); runs = mkdtempSync(join(tmpdir(), "ui-flow-runs-"));
    git("init", "-q", "-b", "main");
    mkdirSync(join(repo, "apps/demo-app"), { recursive: true });
    writeFileSync(join(repo, "apps/demo-app/index.html"), "<!doctype html><h1>before</h1>\n");
    writeFileSync(join(repo, "apps/demo-app/extra.txt"), "keep\n");
    git("add", "-A"); git("commit", "-q", "-m", "init");
  });
  afterEach(() => { rmSync(repo, { recursive: true, force: true }); rmSync(runs, { recursive: true, force: true }); });

  it("seedHejiDemoFixtures populates realistic sanitized sessions and notes", async () => {
    const tmpData = mkdtempSync(join(tmpdir(), "heji-demo-"));
    try {
      const mod = await import(pathToFileURL(join(SKILL, "scripts/lib/fixtures.mjs")).href) as {
        seedHejiDemoFixtures: (dir: string) => { sessions: number; notes: number; sampleSessionRoute: string };
      };
      const info = mod.seedHejiDemoFixtures(tmpData);
      expect(info.sessions).toBeGreaterThanOrEqual(3);
      expect(info.notes).toBeGreaterThanOrEqual(3);
      const bindings = JSON.parse(readFileSync(join(tmpData, "runtime/bindings.json"), "utf8"));
      expect(Object.keys(bindings)).toContain("rt-0000000000000001");
      expect(info.sampleSessionRoute).toBe("/#/rt/rt-0000000000000001");
      expect(existsSync(join(tmpData, "runtime/events/rt-0000000000000001.jsonl"))).toBe(true);
      // 读真实详情投影，防止只改运行时名称却没有可用的加速入口。
      const { RuntimeSessionManager } = await import("../src/manager.js");
      const manager = new RuntimeSessionManager({ dataDir: tmpData, skipRecovery: true });
      try {
        expect(manager.sessionView(info.sampleSessionRoute.split("/").at(-1)!)).toMatchObject({
          readOnly: false, supportsFast: true,
          session: { runtimeKind: "codex", status: "idle", requestedSpeed: "fast" }
        });
        const standard = manager.sessionView("rt-0000000000000002");
        expect(standard.supportsFast).toBe(true);
        expect(standard.session.requestedSpeed ?? "standard").toBe("standard");
        expect(manager.sessionView("rt-0000000000000003").supportsFast).toBeFalsy();
        expect(manager.profile("codex")).toBeUndefined(); // 仅供详情使用，不注册成本机驱动的配置
      } finally {
        manager.shutdown();
      }
      const notes = JSON.parse(readFileSync(join(tmpData, "notes.json"), "utf8"));
      expect(notes.length).toBe(info.notes);
    } finally {
      rmSync(tmpData, { recursive: true, force: true });
    }
  });

  it("start-target serves a brand-new static directory and stops cleanly", async () => {
    const up = node("start-target.mjs", ["--dir", "apps/demo-app", "--run", RUN]);
    expect(up.status, up.stderr).toBe(0);
    const { url } = JSON.parse(up.stdout) as { url: string };
    try {
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("before");
    } finally {
      const down = node("start-target.mjs", ["--stop", "--run", RUN]);
      expect(down.status, down.stderr).toBe(0);
    }
  });

  it("停预览：没权限给进程发信号（沙箱里停别的命令起的服务）时如实报停不掉，不报已停止", async () => {
    // 旧实现没有这个模块（--stop 里吞掉所有错误后直接报 stopped）：按「没有这个函数」断言失败，而不是导入报错
    const mod = await import(pathToFileURL(join(SKILL, "scripts/lib/server-process.mjs")).href).catch(() => ({})) as { stopRecorded?: (rec: unknown, kill?: (pid: number) => void) => number[] };
    expect(typeof mod.stopRecorded).toBe("function");
    const stopRecorded = mod.stopRecorded!;
    expect(readFileSync(join(SKILL, "scripts/start-target.mjs"), "utf8")).toMatch(/const denied = stopRecorded\(rec\);\s+if \(denied\.length\) \{\s+fail\(/);
    const err = (code: string) => Object.assign(new Error(code), { code });
    const sent: number[] = [];
    // 正常：按进程组停一次就够
    expect(stopRecorded({ pid: 4321 }, (pid) => { sent.push(pid); })).toEqual([]);
    expect(sent).toEqual([-4321]);
    // 进程已经不在：组和单个都 ESRCH，算停好了
    expect(stopRecorded({ pid: 4321 }, () => { throw err("ESRCH"); })).toEqual([]);
    // 沙箱：组和单个都 EPERM，服务还活着
    expect(stopRecorded({ pid: 4321 }, () => { throw err("EPERM"); })).toEqual([4321]);
    // 组发不了、单个进程停掉了：算停好
    expect(stopRecorded({ pid: 4321 }, (pid) => { if (pid < 0) throw err("EPERM"); })).toEqual([]);
    // 公开预览转发和页面服务都停不掉：两个都报
    expect(stopRecorded({ pid: 4321, publicPreview: { pid: 4400 } }, () => { throw err("EPERM"); }).sort()).toEqual([4321, 4400]);
    // 记录坏了（0 / 1 / 负数 / 不是数字）：一个信号都不发，否则会打到整组或所有进程
    for (const pid of [0, 1, -5, 1.5, "77", null, undefined]) {
      const calls: number[] = [];
      expect(stopRecorded({ pid, publicPreview: { pid } }, (p) => { calls.push(p); })).toEqual([]);
      expect(calls, String(pid)).toEqual([]);
    }
  });

  it("页面服务没起来：进程已退出就直说启动失败；依赖没准备好又对仓库只读时点明原因，不让模型空等重试", async () => {
    const mod = await import(pathToFileURL(join(SKILL, "scripts/lib/server-process.mjs")).href).catch(() => ({})) as { startFailure?: (a: { exited: boolean; timeoutSec: number; url: string; logTail: string }) => string };
    expect(typeof mod.startFailure).toBe("function");
    const startFailure = mod.startFailure!;
    const url = "http://127.0.0.1:59077/";
    const deps = "> pi-agent@0.1.0 preweb\n> node scripts/prepare-dependencies.mjs\n\n依赖准备失败：EPERM: operation not permitted, open '/repo/.pi-deps.mutex'";
    const readOnly = startFailure({ exited: true, timeoutSec: 90, url, logTail: deps });
    expect(readOnly).toContain("页面服务启动失败（进程已退出）");
    expect(readOnly).not.toContain("90 秒内");
    expect(readOnly).toContain(".pi-deps.mutex");
    expect(readOnly).toMatch(/依赖还没按当前锁文件准备好.*对仓库只读/);
    expect(readOnly).toContain("开始改");
    for (const code of ["EACCES", "EROFS"]) expect(startFailure({ exited: true, timeoutSec: 90, url, logTail: `依赖准备失败：${code}: x` })).toContain("对仓库只读");
    // 别的依赖错误、普通启动失败、真超时：不套这个原因
    expect(startFailure({ exited: true, timeoutSec: 90, url, logTail: "依赖准备失败：Dependency installation failed: ENOTCACHED" })).not.toContain("对仓库只读");
    expect(startFailure({ exited: true, timeoutSec: 90, url, logTail: "Error: listen EPERM" })).not.toContain("对仓库只读");
    const slow = startFailure({ exited: false, timeoutSec: 30, url, logTail: "" });
    expect(slow).toBe("页面服务没有在 30 秒内就绪：http://127.0.0.1:59077/");
  });

  it("rejects modified workspace in review mode; supports deliver mode with before/after shots and safe rollback", () => {
    expect(node("snapshot.mjs", ["--workspace", repo, "--run", RUN]).status).toBe(0);
    // 先列维度（不带 --select 不生成草稿），再按「用户勾选」生成并锁定：手机 + 浅色 + 首屏
    const menu = node("inspection-plan.mjs", ["--run", RUN, "--app", "demo-app", "--routes", '["/"]']);
    expect(menu.status, menu.stderr).toBe(0);
    expect(JSON.parse(menu.stdout).needSelection).toBe(true);
    writeFileSync(join(runs, RUN, "user-selection.json"), JSON.stringify({ routes: ["/"], viewports: ["390x844"], themes: ["light"], states: ["initial"] }));
    const picked = node("inspection-plan.mjs", ["--run", RUN, "--app", "demo-app", "--routes", '["/"]', "--select", '{"viewports":["phone"],"themes":["light"],"states":["initial"]}']);
    expect(picked.status, picked.stderr).toBe(0);
    const confirmedRules = node("inspection-plan.mjs", ["--run", RUN, "--confirm-rules", "{}"]);
    expect(confirmedRules.status, confirmedRules.stderr).toBe(0);
    writeFileSync(join(runs, RUN, "user-rules-confirmed.json"), JSON.stringify({ rulesDigest: JSON.parse(confirmedRules.stdout).rulesDigest }));
    expect(node("inspection-plan.mjs", ["--run", RUN, "--lock"]).status).toBe(0);
    const plan = JSON.parse(readFileSync(join(runs, RUN, "inspection-plan.json"), "utf8")).plan;
    const coverage = {
      // 勾选后必须全部检完，不接受 not_run；本测试只验证报告生成与回滚，所以用已登记的改后截图把每条都记成 failed
      ruleChecks: plan.rules.map((r: { id: string; applicable: boolean; reason: string }) => r.applicable
        ? { id: r.id, status: "failed", detail: "测试夹具：只验证报告生成与回滚", evidence: ["receipt:rc-a1"] }
        : { id: r.id, status: "not_applicable", detail: r.reason }),
      usabilityChecks: plan.scenarios.filter((s: { applicable: boolean }) => s.applicable).map((s: { route: string; viewport: string; theme: string; state: string }) => ({ route: s.route, viewport: s.viewport, theme: s.theme, state: s.state,
        automatic: { status: "failed", detail: "测试夹具：未执行浏览器回归" }, visual: { status: "failed", detail: "测试夹具：未进行视觉验收", receiptId: "rc-a1" } }))
    };
    const f1 = join(runs, "before.png"), f2 = join(runs, "after.png");
    writeFileSync(f1, PNG_1X1); writeFileSync(f2, Buffer.concat([PNG_1X1, Buffer.from("x")]));
    expect(node("record-capture.mjs", ["--run", RUN, "--phase", "before", "--route", "/", "--viewport", "390x844", "--theme", "light", "--receipt", "rc-b1", "--path", f1]).status).toBe(0);

    // 修改文件后 review 模式必须被拒绝（退出码 2）
    writeFileSync(join(repo, "apps/demo-app/index.html"), "<!doctype html><h1>after</h1>\n");
    writeFileSync(join(repo, "apps/demo-app/extra.txt"), "changed-in-run\n");
    writeFileSync(join(runs, RUN, "report.draft.json"), JSON.stringify({
      appId: "demo-app", mode: "review", status: "completed", verification: "not_run", inspection: "browser", summary: "只读", findings: []
    }));
    expect(node("generate-report.mjs", ["--run", RUN]).status).toBe(2);

    // 改为 deliver 模式并登记改后截图 → 正常产出报告与回滚记录
    expect(node("record-capture.mjs", ["--run", RUN, "--phase", "after", "--route", "/", "--viewport", "390x844", "--theme", "light", "--receipt", "rc-a1", "--path", f2]).status).toBe(0);
    writeFileSync(join(runs, RUN, "report.draft.json"), JSON.stringify({
      appId: "demo-app", mode: "deliver", status: "partial", verification: "failed", inspection: "browser",
      summary: "已更新标题；测试夹具把全部检查记为失败，只验证报告生成与回滚",
      verificationEvidence: [{ kind: "screenshot", detail: "390x844 改前后截图已对照", receiptId: "rc-a1" }],
      ...coverage, findings: []
    }));
    const gen = node("generate-report.mjs", ["--run", RUN]);
    expect(gen.status, gen.stderr).toBe(0);
    const out = JSON.parse(gen.stdout) as { reportHtml: string; changedFiles: number; rollbackCommand: string };
    expect(out.changedFiles).toBe(2);
    expect(out.rollbackCommand).toContain("rollback.mjs");
    const html = readFileSync(out.reportHtml, "utf8");
    expect(html).toContain("改前 / 改后对照");
    expect(html).toContain("rc-b1");
    expect(html).toContain("rc-a1");

    // 模拟用户在报告之后又手动编辑了 extra.txt：rollback 应只还原 index.html，保护 extra.txt 不被覆盖！
    writeFileSync(join(repo, "apps/demo-app/extra.txt"), "user-later-edit\n");
    const rb = node("rollback.mjs", ["--run", RUN]);
    expect(rb.status).toBe(2); // 有 skipped 文件返回 2
    const rbOut = JSON.parse(rb.stdout) as { restored: string[]; skipped: Array<{ path: string; reason: string }> };
    expect(rbOut.restored).toEqual(["apps/demo-app/index.html"]);
    expect(rbOut.skipped[0].path).toBe("apps/demo-app/extra.txt");
    expect(readFileSync(join(repo, "apps/demo-app/index.html"), "utf8")).toBe("<!doctype html><h1>before</h1>\n");
    expect(readFileSync(join(repo, "apps/demo-app/extra.txt"), "utf8")).toBe("user-later-edit\n");
  });
});
