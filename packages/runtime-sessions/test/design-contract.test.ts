import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collectDesignChanges, designAppOf, designModesFileOf, DESIGN_REGISTRY_FILE, forgetDesignRegistry,
  isRegisteredUiFile, readDesignModeOverrides, readDesignRegistry, registryDesignEnabled, registryGovernsDesign, relativeInApp, setDesignModeOverridesFile,
} from "../src/design-contract.js";
import { DESIGN_CHECK_UNAVAILABLE, designContextBlock, hasDesignSystem, isDesignUiFile } from "../src/design-drift.js";
import { isPolishUiFile } from "../src/design-polish.js";

const REGISTRY = {
  schemaVersion: 3,
  policyVersion: "v1",
  targets: [
    { appId: "heji-web", name: "主应用", workspace: "apps/web", primaryCss: "apps/web/public/styles.css", adapterId: "heji-web", mode: "enforced", tier: "core" },
    { appId: "policy-book", name: "家庭保单", workspace: "apps/policy-book", primaryCss: "apps/policy-book/styles.css", adapterId: "static-site", mode: "enforced", tier: "optional" },
    // 不在 apps/ 路径下的普通前端工程：用 generic-web adapter 识别
    { appId: "family-recipe", name: "家庭食谱本", workspace: "projects/family-recipe", adapterId: "generic-web", mode: "advisory" },
    { appId: "experiment", name: "实验应用", workspace: "labs/experiment", adapterId: "generic-web", mode: "off" },
  ],
};

describe("design contract: 应用注册表与 adapter", () => {
  let root: string;
  const put = (rel: string, text: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  const registryOf = (file = REGISTRY) => put(DESIGN_REGISTRY_FILE, JSON.stringify(file, null, 2));

  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "rt-design-contract-")); });
  afterEach(() => { forgetDesignRegistry(root); rmSync(root, { recursive: true, force: true }); });

  it("读 v3 注册表：保留旧字段，补齐 adapter / mode / policy 默认值", () => {
    registryOf();
    const registry = readDesignRegistry(root)!;
    expect(registry.schemaVersion).toBe(3);
    expect(registry.policyVersion).toBe("v1");
    expect(registry.warnings).toEqual([]);
    const main = registry.apps.find((a) => a.appId === "heji-web")!;
    expect(main).toMatchObject({ workspace: "apps/web", adapterId: "heji-web", mode: "enforced", policyVersion: "v1", tier: "core" });
    expect(registry.apps.find((a) => a.appId === "family-recipe")!.mode).toBe("advisory");
  });

  it("读 v2 注册表（没有治理字段）也能用：缺省 advisory + generic-web，不报错", () => {
    put(DESIGN_REGISTRY_FILE, JSON.stringify({ schemaVersion: 2, targets: [{ appId: "ring-toss", workspace: "apps/ring-toss", primaryCss: "apps/ring-toss/styles.css", themes: ["light"] }] }));
    const registry = readDesignRegistry(root)!;
    expect(registry.schemaVersion).toBe(2);
    expect(registry.apps[0]).toMatchObject({ appId: "ring-toss", adapterId: "generic-web", mode: "advisory" });
  });

  it("跳过不合法登记并说明原因，而不是静默吞掉", () => {
    put(DESIGN_REGISTRY_FILE, JSON.stringify({ schemaVersion: 3, targets: [
      { appId: "ok", workspace: "apps/ok" },
      { workspace: "apps/no-id" },
      { appId: "no-workspace" },
      { appId: "absolute", workspace: "/etc/passwd" },
      { appId: "escape", workspace: "apps/../../outside" },
      { appId: "backslash", workspace: "apps\\win" },
      { appId: "dupe", workspace: "apps/dupe" },
      { appId: "dupe", workspace: "apps/dupe2" },
      { appId: "bad-mode", workspace: "apps/bad-mode", mode: "whatever" },
      { appId: "unknown-adapter", workspace: "apps/x", adapterId: "stitch-cloud" },
    ] }));
    const registry = readDesignRegistry(root)!;
    expect(registry.apps.map((a) => a.appId)).toEqual(["ok", "dupe", "bad-mode", "unknown-adapter"]);
    expect(registry.apps.find((a) => a.appId === "bad-mode")!.mode).toBe("advisory");
    expect(registry.apps.find((a) => a.appId === "unknown-adapter")!.adapterId).toBe("stitch-cloud");
    const text = registry.warnings.join("\n");
    for (const need of ["缺 appId", "no-workspace", "absolute", "escape", "backslash", "dupe", "bad-mode", "unknown-adapter"]) expect(text).toContain(need);
  });

  it("注册表坏了返回空登记 + 原因，不抛错、不误判成「有治理」", () => {
    put(DESIGN_REGISTRY_FILE, "{ not json");
    const registry = readDesignRegistry(root)!;
    expect(registry.apps).toEqual([]);
    expect(registry.warnings[0]).toContain("注册表读不了");
    expect(registryGovernsDesign(root)).toBe(false);
  });

  it("adapter 决定哪些文件算界面文件：主界面 / 静态站点 / 普通前端工程", () => {
    registryOf();
    const registry = readDesignRegistry(root)!;
    const web = registry.apps.find((a) => a.appId === "heji-web")!;
    expect(isRegisteredUiFile(web, "public/styles.css")).toBe(true);
    expect(isRegisteredUiFile(web, "public/runtime-chat.js")).toBe(true);
    expect(isRegisteredUiFile(web, "public/img/a.png")).toBe(false);
    expect(isRegisteredUiFile(web, "src/server.ts")).toBe(false);
    expect(isRegisteredUiFile(web, "public/runtime-chat.js", "polish")).toBe(true);
    expect(isRegisteredUiFile(web, "public/index.html", "drift")).toBe(false);
    expect(isRegisteredUiFile(web, "public/index.html", "polish")).toBe(true);

    const book = registry.apps.find((a) => a.appId === "policy-book")!;
    expect(isRegisteredUiFile(book, "styles.css")).toBe(true);
    expect(isRegisteredUiFile(book, "js/app.js", "polish")).toBe(true);
    expect(isRegisteredUiFile(book, "js/app.js", "drift")).toBe(false);
    expect(isRegisteredUiFile(book, "test/app.test.js", "polish")).toBe(false);

    const recipe = registry.apps.find((a) => a.appId === "family-recipe")!;
    expect(isRegisteredUiFile(recipe, "src/App.tsx", "polish")).toBe(true);
    expect(isRegisteredUiFile(recipe, "src/styles/main.css")).toBe(true);
    expect(isRegisteredUiFile(recipe, "src/App.test.tsx", "polish")).toBe(false);
    expect(isRegisteredUiFile(recipe, "node_modules/pkg/x.css")).toBe(false);
    expect(isRegisteredUiFile(recipe, "docs/readme.md", "polish")).toBe(false);
  });

  it("最长 workspace 命中：父子登记不串应用", () => {
    put(DESIGN_REGISTRY_FILE, JSON.stringify({ schemaVersion: 3, targets: [
      { appId: "parent", workspace: "apps/parent", adapterId: "static-site" },
      { appId: "child", workspace: "apps/parent/child", adapterId: "generic-web" },
    ] }));
    const registry = readDesignRegistry(root)!;
    expect(designAppOf(registry, "apps/parent/child/src/a.tsx")!.appId).toBe("child");
    expect(designAppOf(registry, "apps/parent/styles.css")!.appId).toBe("parent");
    expect(designAppOf(registry, "apps/other/styles.css")).toBeUndefined();
    expect(relativeInApp(registry.apps[0]!, "apps/parent/child/x")).toBe("child/x");
    expect(relativeInApp(registry.apps[0]!, "apps/other/x")).toBeNull();
  });

  it("A02/A04：一轮改两个应用 + 共享组件，各自分组、互不影响，共享组件算主应用的界面文件", () => {
    registryOf();
    const set = collectDesignChanges(root, [
      "apps/web/public/styles.css", "apps/web/public/notes-shared.js",
      "apps/policy-book/styles.css",
      "docs/design/README.md",
    ]);
    expect(set.registered).toBe(true);
    expect(set.apps.map((a) => a.appId)).toEqual(["heji-web", "policy-book"]);
    expect(set.apps[0]!.files).toEqual(["apps/web/public/notes-shared.js", "apps/web/public/styles.css"]);
    expect(set.apps[1]!.files).toEqual(["apps/policy-book/styles.css"]);
    expect(set.uiFiles).toEqual(["apps/policy-book/styles.css", "apps/web/public/notes-shared.js", "apps/web/public/styles.css"]);
    expect(set.ambiguous).toEqual([]);
  });

  it("A03：不在原 apps/ 路径、也没有旧目录形态的界面文件，按登记 + adapter 进入治理", () => {
    registryOf();
    const set = collectDesignChanges(root, ["projects/family-recipe/src/App.tsx", "projects/family-recipe/src/app.css"], "polish");
    expect(set.apps.map((a) => a.appId)).toEqual(["family-recipe"]);
    expect(set.apps[0]!.files).toEqual(["projects/family-recipe/src/App.tsx", "projects/family-recipe/src/app.css"]);
  });

  it("没登记却像界面文件的路径进 ambiguous，平台代码与散落脚本不误报", () => {
    registryOf();
    put("projects/unknown-app/index.html", "<!doctype html>");
    const set = collectDesignChanges(root, ["projects/unknown-app/src/App.tsx", "apps/web/src/server.ts", "scripts/deploy.mjs", "apps/homebrew/lib/build.mjs", "README.md"]);
    expect(set.apps).toEqual([]);
    expect(set.ambiguous).toEqual(["projects/unknown-app/src/App.tsx"]);
  });

  it("设置页调过的严格度覆盖注册表登记值：只提醒照样检查，不检查就退出治理；坏条目回到登记值", () => {
    registryOf();
    const store = join(root, "data", "ui-refinement", "design-revisions");
    const modes = designModesFileOf(store);
    expect(modes).toBe(join(root, "data", "ui-refinement", "design-modes.json"));
    mkdirSync(dirname(modes), { recursive: true });
    writeFileSync(modes, JSON.stringify({ schemaVersion: 1, apps: { "policy-book": { mode: "off" }, "heji-web": { mode: "advisory" }, "family-recipe": { mode: "strict" } } }));
    try {
      setDesignModeOverridesFile(modes);
      expect([...readDesignModeOverrides()]).toEqual([["policy-book", "off"], ["heji-web", "advisory"]]);
      const registry = readDesignRegistry(root)!;
      expect(registry.apps.find((a) => a.appId === "heji-web")).toMatchObject({ mode: "advisory", registryMode: "enforced" });
      expect(registry.apps.find((a) => a.appId === "policy-book")).toMatchObject({ mode: "off", registryMode: "enforced" });
      // 不合法的值不覆盖：回到登记的 advisory，也不出现 registryMode
      expect(registry.apps.find((a) => a.appId === "family-recipe")).toEqual(expect.objectContaining({ mode: "advisory" }));
      expect(registry.apps.find((a) => a.appId === "family-recipe")!.registryMode).toBeUndefined();
      // 关掉的应用不再进需要治理的分组
      const set = collectDesignChanges(root, ["apps/policy-book/styles.css", "apps/web/public/styles.css"]);
      expect(set.apps.map((g) => g.appId)).toEqual(["heji-web"]);
      expect(set.off.map((g) => g.appId)).toEqual(["policy-book"]);
      // 覆盖文件坏掉：当没有覆盖，治理照旧，不会因此关掉
      writeFileSync(modes, "{坏");
      expect(readDesignRegistry(root)!.apps.find((a) => a.appId === "policy-book")!.mode).toBe("enforced");
    } finally { setDesignModeOverridesFile(undefined); }
    expect(readDesignRegistry(root)!.apps.find((a) => a.appId === "heji-web")!.mode).toBe("enforced");
  });

  it("mode=off 的应用单独列出，不并入需要治理的界面文件", () => {
    registryOf();
    const set = collectDesignChanges(root, ["labs/experiment/src/main.css", "apps/web/public/styles.css"]);
    expect(set.off.map((a) => a.appId)).toEqual(["experiment"]);
    expect(set.uiFiles).toEqual(["apps/web/public/styles.css"]);
  });

  it("没有注册表的旧工作区：退回兼容判据，registered=false", () => {
    const set = collectDesignChanges(root, ["apps/web/public/styles.css", "apps/web/src/server.ts"], "drift", { legacy: isDesignUiFile });
    expect(set.registered).toBe(false);
    expect(set.apps).toEqual([]);
    expect(set.uiFiles).toEqual(["apps/web/public/styles.css"]);
    expect(collectDesignChanges(root, ["apps/policy-book/js/game.js"], "polish", { legacy: isPolishUiFile }).uiFiles).toEqual(["apps/policy-book/js/game.js"]);
  });

  it("治理开关：全部 off 或没有注册表时不算启用", () => {
    put(DESIGN_REGISTRY_FILE, JSON.stringify({ schemaVersion: 3, targets: [{ appId: "a", workspace: "apps/a", mode: "off" }] }));
    expect(registryGovernsDesign(root)).toBe(false);
    expect(registryDesignEnabled(root)).toBe(false);
    registryOf();
    expect(registryGovernsDesign(root)).toBe(true);
    expect(registryDesignEnabled(root)).toBe(true);
    rmSync(join(root, DESIGN_REGISTRY_FILE));
    forgetDesignRegistry(root);
    expect(registryDesignEnabled(root)).toBeUndefined();
  });
});

describe("design context: 注入与检查器解耦", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "rt-design-context-")); });
  afterEach(() => { forgetDesignRegistry(root); rmSync(root, { recursive: true, force: true }); });

  it("有注册表就算有设计治理，不再要求主仓库固定基线与原则文档", () => {
    mkdirSync(join(root, dirname(DESIGN_REGISTRY_FILE)), { recursive: true });
    writeFileSync(join(root, DESIGN_REGISTRY_FILE), JSON.stringify(REGISTRY));
    expect(hasDesignSystem(root)).toBe(true);
  });

  it("注册表里所有应用都 off 就是明确关掉，不再退回旧判据", () => {
    mkdirSync(join(root, "apps/web/.design"), { recursive: true });
    writeFileSync(join(root, "apps/web/.design/ratchet-baseline.json"), "{}");
    mkdirSync(join(root, "docs/design"), { recursive: true });
    writeFileSync(join(root, "docs/design/ui-principles.md"), "# p");
    expect(hasDesignSystem(root)).toBe(true);
    mkdirSync(join(root, dirname(DESIGN_REGISTRY_FILE)), { recursive: true });
    writeFileSync(join(root, DESIGN_REGISTRY_FILE), JSON.stringify({ schemaVersion: 3, targets: [{ appId: "heji-web", workspace: "apps/web", mode: "off" }] }));
    expect(hasDesignSystem(root)).toBe(false);
  });

  it("没有注册表时退回旧判据（棘轮基线 + 原则文档），其他项目不注入", () => {
    expect(hasDesignSystem(root)).toBe(false);
    mkdirSync(join(root, "apps/web/.design"), { recursive: true });
    writeFileSync(join(root, "apps/web/.design/ratchet-baseline.json"), "{}");
    mkdirSync(join(root, "docs/design"), { recursive: true });
    writeFileSync(join(root, "docs/design/ui-principles.md"), "# p");
    expect(hasDesignSystem(root)).toBe(true);
  });

  it("检查器不可用也照样给规范，但明确写出这轮没有自动检查", () => {
    const available = designContextBlock();
    expect(available.startsWith("【平台设计规范】")).toBe(true);
    expect(available).not.toContain(DESIGN_CHECK_UNAVAILABLE);
    expect(available.length).toBeLessThan(700);
    const degraded = designContextBlock(false);
    expect(degraded).toContain(DESIGN_CHECK_UNAVAILABLE);
    expect(degraded).toContain("TOKENS");
    expect(degraded.length).toBeLessThan(800);
  });
});
