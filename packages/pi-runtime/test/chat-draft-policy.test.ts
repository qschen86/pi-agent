/**
 * 问答阶段出稿（v4.37）：问答会话只能往 <仓库>/.ui-refinement-runs/ 写设计稿、只能跑界面打磨的出稿脚本。
 * 规则 chat-draft-policy.mjs 由 Pi 工具闸门和 Claude PreToolUse 共用；这里测规则本身和 Pi 闸门的接线。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatDraftBrowserAllowed, chatDraftReadAllowed, chatDraftViolation } from "../src/chat-draft-policy.mjs";
import { createPiToolGate } from "../src/pi-approval-extension.js";

let repo: string, draftDir: string;
const SKILL = "/Users/x/.pi-agent-gui/slots/green/skills/platform/ui-design-refinement/scripts";
beforeAll(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "chat-draft-")));
  mkdirSync(join(repo, ".git")); mkdirSync(join(repo, "apps/web/public"), { recursive: true });
  draftDir = join(repo, ".ui-refinement-runs");
  mkdirSync(draftDir);
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));
const ctx = () => ({ cwd: repo, draftDir });
const bash = (command: string) => chatDraftViolation("Bash", { command }, ctx());

describe("草稿区：写文件", () => {
  it("草稿目录里的写入放行（相对 / 绝对路径、Claude 与 Pi 的工具名）", () => {
    expect(chatDraftViolation("Write", { file_path: join(draftDir, "ui-20261216-1300-ab12/proto/a.html") }, ctx())).toBeUndefined();
    expect(chatDraftViolation("Edit", { file_path: ".ui-refinement-runs/ui-20261216-1300-ab12/proto/manifest.json" }, ctx())).toBeUndefined();
    expect(chatDraftViolation("write", { path: ".ui-refinement-runs/x/a.css" }, ctx())).toBeUndefined();
  });
  it("草稿目录以外一律拒绝：代码文件、.. 逃逸、草稿目录本身、缺路径", () => {
    for (const p of ["apps/web/public/x.js", join(repo, "AGENTS.md"), ".ui-refinement-runs/../apps/web/public/x.js", ".ui-refinement-runs", "/tmp/a.txt"]) {
      expect(chatDraftViolation("Write", { file_path: p }, ctx()), p).toMatch(/^CHAT_DRAFT_ONLY/);
    }
    expect(chatDraftViolation("edit", { path: "apps/web/public/x.js" }, ctx())).toMatch(/要我开始改吗/);
    expect(chatDraftViolation("NotebookEdit", { notebook_path: "a.ipynb" }, ctx())).toMatch(/^CHAT_DRAFT_ONLY/);
    expect(chatDraftViolation("Write", {}, ctx())).toMatch(/缺少目标路径/);
  });
  it("与写文件、命令无关的工具不归这道闸门管", () => {
    expect(chatDraftViolation("Read", { file_path: "apps/web/public/x.js" }, ctx())).toBeUndefined();
    expect(chatDraftViolation("mcp__platform_browser__browser", {}, ctx())).toBeUndefined();
  });
});

describe("问答阶段写本项目记忆（Claude）", () => {
  let home: string, memoryDir: string, otherMemory: string;
  beforeAll(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "chat-draft-memory-")));
    memoryDir = join(home, ".claude/projects/-repo/memory"); otherMemory = join(home, ".claude/projects/-other/memory");
    mkdirSync(memoryDir, { recursive: true }); mkdirSync(otherMemory, { recursive: true });
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const mctx = () => ({ cwd: repo, draftDir, memoryDirs: [memoryDir] });
  it("本项目记忆目录里的 .md 能写、能改", () => {
    expect(chatDraftViolation("Write", { file_path: join(memoryDir, "chat-readonly-no-confirm.md"), content: "x" }, mctx())).toBeUndefined();
    expect(chatDraftViolation("Edit", { file_path: join(memoryDir, "MEMORY.md") }, mctx())).toBeUndefined();
    expect(chatDraftViolation("Write", { file_path: join(memoryDir, "sub/x.md") }, mctx())).toBeUndefined();
  });
  it("记忆目录外、非 .md、其他项目的记忆、.. 逃逸、没给记忆目录都拒绝", () => {
    for (const p of [join(memoryDir, "a.json"), join(memoryDir, "../CLAUDE.md"), join(memoryDir, "../../-other/memory/a.md"), join(otherMemory, "a.md"), join(home, ".claude/CLAUDE.md"), join(repo, "README.md"), memoryDir]) {
      expect(chatDraftViolation("Write", { file_path: p }, mctx()), p).toMatch(/^CHAT_DRAFT_ONLY/);
    }
    expect(chatDraftViolation("NotebookEdit", { notebook_path: join(memoryDir, "a.md") }, mctx())).toMatch(/^CHAT_DRAFT_ONLY/);
    expect(chatDraftViolation("Write", { file_path: join(memoryDir, "a.md") }, ctx())).toMatch(/^CHAT_DRAFT_ONLY/);
  });
  it("记忆目录不能用命令删、改", () => {
    expect(chatDraftViolation("Bash", { command: `rm ${join(memoryDir, "a.md")}` }, mctx())).toMatch(/rm 只能操作草稿目录/);
    expect(chatDraftViolation("Bash", { command: `echo x > ${join(memoryDir, "a.md")}` }, mctx())).toMatch(/输出重定向/);
  });
});

describe("草稿区：命令", () => {
  const allowed: Array<[string, string]> = [
    ["出稿", `node ${SKILL}/draft.mjs --manifest .ui-refinement-runs/ui-20261216-1300-ab12/proto/manifest.json`],
    ["起演示页面", `node ${SKILL}/start-target.mjs --app web --run ui-20261216-1300-ab12`],
    ["导出真实页面到草稿区", `node ${SKILL}/capture-page.mjs --run ui-20261216-1300-ab12 --route "#/" --out .ui-refinement-runs/ui-20261216-1300-ab12/proto/real-list.html`],
    ["读风格", `node ${SKILL}/style.mjs read --app web`],
    ["风格体检", `node ${SKILL}/style.mjs audit --app web 2>&1 | tail -20`],
    ["定位应用", `cd ${repo} && node ${SKILL}/resolve-target.mjs --hint 设置页`],
    ["仓库里的同一份技能脚本", "node skills/platform/ui-design-refinement/scripts/preview.mjs build --run ui-20261216-1300-ab12"],
    ["只读命令", "ls -la apps/web/public | head -20; git status --short; git log --oneline -5"],
    ["grep / sed -n 读文件", "grep -rn token apps/web/public/styles.css | head; sed -n '1,40p' apps/web/public/styles.css"],
    ["在草稿区建目录、复制文件", "mkdir -p .ui-refinement-runs/ui-20261216-1300-ab12/proto && cp apps/web/public/styles.css .ui-refinement-runs/ui-20261216-1300-ab12/proto/"],
    ["输出重定向到草稿区或丢弃", `node ${SKILL}/draft.mjs --manifest m.json > .ui-refinement-runs/log.txt 2>/dev/null`],
    ["删草稿区里的旧稿", "rm -rf .ui-refinement-runs/ui-20261216-1300-ab12/proto/old"],
    ["限时包装的只读搜索", "gtimeout 120 grep -rn token apps/web/public | head -20"],
    ["timeout 带选项", "timeout -s KILL 30s rg -n token apps && timeout --preserve-status 5 git log --oneline -3"],
    ["限时包装出稿脚本", `timeout 300 node ${SKILL}/draft.mjs --manifest m.json`],
  ];
  it.each(allowed)("放行：%s", (_name, command) => { expect(bash(command)).toBeUndefined(); });

  const denied: Array<[string, string, RegExp]> = [
    ["重定向写代码文件", "echo x > apps/web/public/a.ts", /输出重定向/],
    ["追加写文件", "cat a >> AGENTS.md", /输出重定向/],
    ["git 提交", "git commit -am x", /git commit 不是只读/],
    ["git 指定配置", "git -c core.pager=x log", /git 不能改配置/],
    ["sed 原地改", "sed -i '' 's/a/b/' apps/web/public/x.js", /sed 不能原地改/],
    ["sed 写文件", "sed -n 'w out.txt' a.txt", /sed 脚本里不能写文件/],
    ["删代码", "rm -rf apps", /rm 只能操作草稿目录/],
    ["移出草稿区", "mv .ui-refinement-runs/a.html apps/web/public/a.html", /mv 只能操作草稿目录/],
    ["复制到代码目录", "cp .ui-refinement-runs/a.html apps/web/public/", /cp 只能复制到草稿目录/],
    ["装依赖", "npm install left-pad", /不能运行 npm/],
    ["部署脚本", "scripts/deploy-gui.sh --when-idle", /不能运行 deploy-gui.sh/],
    ["node -e", "node -e \"require('fs').writeFileSync('a','b')\"", /node 只能直接运行出稿脚本/],
    ["node 跑任意脚本", "node scripts/version-web-assets.mjs", /node 只能运行界面打磨的出稿脚本/],
    ["草稿区里伪造的技能脚本", "node .ui-refinement-runs/x/skills/platform/ui-design-refinement/scripts/draft.mjs", /草稿目录里的脚本/],
    ["style 写入", `node ${SKILL}/style.mjs sync --app web --write`, /只能 read \/ audit/],
    ["style read 带 --write", `node ${SKILL}/style.mjs read --app web --write`, /不能 --write/],
    ["capture-page 导出到代码目录", `node ${SKILL}/capture-page.mjs --run r --out apps/web/public/x.html`, /--out 只能指向草稿目录/],
    ["capture-page 不给 --out", `node ${SKILL}/capture-page.mjs --run r`, /要用 --out/],
    ["改写运行目录", `node ${SKILL}/draft.mjs --manifest m.json --runs-dir /tmp/elsewhere`, /--runs-dir 只能指向草稿目录/],
    ["换成别的仓库跑", `node ${SKILL}/draft.mjs --manifest m.json --cwd /tmp`, /只能在本仓库里运行/],
    ["跑到其他会话的 worktree", `cd .pi-worktrees/rt-other && node ${SKILL}/draft.mjs --manifest m.json`, /只能在本仓库里运行/],
    ["环境变量改运行目录", `UI_REFINE_RUNS_DIR=/tmp node ${SKILL}/draft.mjs --manifest m.json`, /不能设置环境变量/],
    ["命令替换", "ls $(echo apps)", /命令替换/],
    ["heredoc 写文件", "cat <<EOF > .ui-refinement-runs/a.html\nhi\nEOF", /heredoc/],
    ["嵌套 shell", "bash -c 'echo x > a'", /不能运行 bash/],
    ["花括号展开逃逸", "rm .ui-refinement-runs/{a,../../x}", /rm 只能操作草稿目录/],
    ["find -delete", "find . -name '*.js' -delete", /find 不能带删除/],
    ["curl 调本机接口", "curl -X POST http://127.0.0.1:8780/api/x", /不能运行 curl/],
    ["限时包装写命令", "gtimeout 60 npm install left-pad", /不能运行 npm/],
    ["限时包装 git 提交", "timeout 10 git commit -am x", /git commit 不是只读/],
    ["限时包装嵌套 shell", "timeout 10 bash -c 'echo x > a'", /不能运行 bash/],
    ["限时包装设环境变量", "timeout 10 FOO=1 ls", /不能设置环境变量/],
    ["限时包装缺时长", "timeout grep x a", /timeout 后面要跟时长/],
    ["限时包装 cd", "timeout 5 cd /tmp", /timeout 里不能 cd/],
  ];
  it.each(denied)("拒绝：%s", (_name, command, why) => {
    const reason = bash(command);
    expect(reason).toMatch(/^CHAT_DRAFT_ONLY/);
    expect(reason).toMatch(why);
  });
});

describe("出稿时的读取和平台浏览器不用每次批准", () => {
  it("读技能目录和草稿区放行；读其他地方不放行（照常走 runtime 的权限询问）", () => {
    const c = { cwd: repo, draftDir, readRoots: [SKILL.replace(/\/scripts$/, "")] };
    expect(chatDraftReadAllowed("Read", { file_path: `${SKILL.replace(/\/scripts$/, "")}/references/prototype.md` }, c)).toBe(true);
    expect(chatDraftReadAllowed("Grep", { pattern: "x", path: `${SKILL}` }, c)).toBe(true);
    expect(chatDraftReadAllowed("Read", { file_path: ".ui-refinement-runs/x/proto/a.html" }, c)).toBe(true);
    expect(chatDraftReadAllowed("Read", { file_path: "/Users/x/.ssh/id_rsa" }, c)).toBe(false);
    expect(chatDraftReadAllowed("Read", { file_path: `${SKILL}/../../other-skill/SKILL.md` }, c)).toBe(false);
    expect(chatDraftReadAllowed("Glob", { pattern: "**/*.ts" }, c)).toBe(false);
    expect(chatDraftReadAllowed("Write", { file_path: ".ui-refinement-runs/a.html" }, c)).toBe(false);
  });
  it("平台浏览器：只读动作放行；点击 / 输入只在最近打开的是本机预览页时放行", () => {
    for (const action of ["open", "inspect", "query", "viewport", "theme", "screenshot", "close"]) expect(chatDraftBrowserAllowed({ action }, undefined), action).toBe(true);
    expect(chatDraftBrowserAllowed({ action: "click", text: "夜间" }, "http://127.0.0.1:4188/")).toBe(true);
    expect(chatDraftBrowserAllowed({ action: "fill", selector: "input", value: "x" }, "http://localhost:5173/#/")).toBe(true);
    expect(chatDraftBrowserAllowed({ action: "click", text: "部署" }, "https://console.example.com/#/rt")).toBe(false);
    expect(chatDraftBrowserAllowed({ action: "click", text: "x" }, undefined)).toBe(false);
    expect(chatDraftBrowserAllowed({ action: "click", text: "x" }, "http://127.0.0.1.evil.example/")).toBe(false);
    expect(chatDraftBrowserAllowed({ action: "upload", path: "a.png" }, "https://console.example.com/")).toBe(false);
  });
});

describe("Pi 工具闸门：只读会话带草稿区", () => {
  const call = (toolName: string, input: Record<string, unknown>, id = `c-${Math.random()}`) => ({ toolName, toolCallId: id, input });
  const ui = { hasUI: true, ui: { confirm: async () => { throw new Error("草稿区不该弹审批"); } } };
  it("写草稿区、跑出稿脚本直接放行（不弹审批）；写代码、跑别的命令拒绝", async () => {
    const gate = createPiToolGate("pi-read-only", undefined, false, false, undefined, { cwd: repo, draftDir });
    expect(await gate(call("write", { path: ".ui-refinement-runs/x/a.html", content: "<p>" }), ui)).toBeUndefined();
    expect(await gate(call("bash", { command: `node ${SKILL}/draft.mjs --manifest m.json` }), ui)).toBeUndefined();
    expect(await gate(call("edit", { path: "apps/web/public/x.js" }), ui)).toMatchObject({ block: true, reason: expect.stringMatching(/^CHAT_DRAFT_ONLY/) });
    expect(await gate(call("bash", { command: "git commit -am x" }), ui)).toMatchObject({ block: true, reason: expect.stringMatching(/git commit/) });
    expect(await gate(call("read", { path: "apps/web/public/x.js" }), ui)).toBeUndefined();
  });
  it("没有草稿区的只读会话照旧：写入与命令一律拒绝", async () => {
    const gate = createPiToolGate("pi-read-only");
    expect(await gate(call("write", { path: ".ui-refinement-runs/x/a.html" }), ui)).toEqual({ block: true, reason: "Read-only conversation" });
    expect(await gate(call("bash", { command: "ls" }), ui)).toEqual({ block: true, reason: "Read-only conversation" });
  });
  it("开了 Pi 自带记忆：问答阶段记忆工具直接放行；没有草稿区或没开记忆仍拒绝", async () => {
    const gate = createPiToolGate("pi-read-only", undefined, true, true, undefined, { cwd: repo, draftDir });
    for (const t of ["memory_add", "memory_replace", "memory_remove", "memory_search", "memory_fact_submit"]) expect(await gate(call(t, {}), ui), t).toBeUndefined();
    expect(await gate(call("skill_manage", {}), ui)).toMatchObject({ block: true });
    expect(await createPiToolGate("pi-read-only", undefined, true, false, undefined, { cwd: repo, draftDir })(call("memory_fact_submit", {}), ui)).toMatchObject({ block: true });
    expect(await createPiToolGate("pi-read-only", undefined, true)(call("memory_add", {}), ui)).toMatchObject({ block: true });
    expect(await createPiToolGate("pi-read-only", undefined, false, false, undefined, { cwd: repo, draftDir })(call("memory_add", {}), ui)).toMatchObject({ block: true });
  });
  it("草稿区只在只读会话里生效：工作区沙盒会话照常走审批", async () => {
    let asked = 0;
    const gate = createPiToolGate("pi-ask", undefined, false, false, undefined, { cwd: repo, draftDir });
    await gate(call("write", { path: "apps/web/public/x.js" }), { hasUI: true, ui: { confirm: async () => { asked++; return true; } } });
    expect(asked).toBe(1);
  });
});

describe("Pi 沙箱：问答出稿只多放行草稿目录", () => {
  it("只读会话带草稿区：开 write / edit / bash，OS 沙箱里能写草稿目录、写不了工作区其他文件；不带就照旧只读", async () => {
    const { preparePiChatBoundary } = await import("../src/pi-boundary.js");
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { writeFileSync, existsSync } = await import("node:fs");
    const d = realpathSync(mkdtempSync(join(tmpdir(), "chat-draft-boundary-")));
    try {
      const workspace = join(d, "work"), source = join(d, "source"), skill = join(d, "skills/platform/ui-design-refinement");
      mkdirSync(workspace); mkdirSync(source); mkdirSync(skill, { recursive: true });
      writeFileSync(join(source, "auth.json"), "{}");
      const draft = join(workspace, ".ui-refinement-runs");
      const boundary = await preparePiChatBoundary({ workspace, sourceAgentDir: source, runtimeRoot: join(d, "runtime"), guardDir: join(d, "guard"), provider: "deepseek", mode: "pi-read-only", chatDraft: { dir: draft, readRoots: [skill] } });
      try {
        expect(existsSync(draft)).toBe(true);
        expect(boundary.env["PI_CHAT_DRAFT_DIR"]).toBe(draft);
        const tools = boundary.argsPrefix[boundary.argsPrefix.indexOf("--tools") + 1]!.split(",");
        expect(tools).toEqual(expect.arrayContaining(["read", "write", "edit", "bash"]));
        expect(existsSync(join(d, "guard", "chat-draft-policy.mjs"))).toBe(true);
        const script = "const fs=require('node:fs');const [draft,ws]=process.argv.slice(1);const out={};try{fs.writeFileSync(draft+'/a.html','x');out.draft=true}catch(e){out.draft=e.code}try{fs.writeFileSync(ws+'/a.js','x');out.code=true}catch(e){out.code=e.code}console.log(JSON.stringify(out));";
        const wrapped = await boundary.wrap(process.execPath, ["-e", script, draft, workspace]);
        const result = await promisify(execFile)(wrapped.command, wrapped.args, { cwd: workspace, env: { ...boundary.env, ...wrapped.env } });
        const out = JSON.parse(result.stdout);
        expect(out.draft).toBe(true);
        expect(["EPERM", "EACCES"]).toContain(out.code);
      } finally { await boundary.dispose(); }
      const plain = await preparePiChatBoundary({ workspace, sourceAgentDir: source, runtimeRoot: join(d, "runtime2"), guardDir: join(d, "guard2"), provider: "deepseek", mode: "pi-read-only" });
      try {
        expect(plain.env["PI_CHAT_DRAFT_DIR"]).toBeUndefined();
        const tools = plain.argsPrefix[plain.argsPrefix.indexOf("--tools") + 1]!.split(",");
        expect(tools).not.toContain("write"); expect(tools).not.toContain("bash");
      } finally { await plain.dispose(); }
    } finally { rmSync(d, { recursive: true, force: true }); }
  }, 30_000);
});
