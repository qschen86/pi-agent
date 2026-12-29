/**
 * 问答阶段出稿（v4.37）：问答会话只能往 <仓库>/.ui-refinement-runs/ 写设计稿、只能跑界面打磨的出稿脚本。
 * 规则 chat-draft-policy.mjs 由 Pi 工具闸门和 Claude PreToolUse 共用；这里测规则本身和 Pi 闸门的接线。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatDraftBrowserAllowed, chatDraftEscalationAllowed, chatDraftGoverns, chatDraftReadAllowed, chatDraftViolation, codexDraftHookViolation } from "../src/chat-draft-policy.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createPiToolGate } from "../src/pi-approval-extension.js";

let repo: string, draftDir: string;
const SKILL = "/Users/x/.pi-agent-gui/slots/green/skills/platform/ui-design-refinement/scripts";
const MWG = "/Users/x/.pi-agent-gui/slots/green/skills/platform/modern-web-guidance/mwg.mjs";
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
  it("Python 检查只解析源码，不执行待检查的写入", () => {
    const marker = join(repo, "checker-must-not-execute");
    expect(bash(`python3 -ISB -c 'open("${marker}", "w")'`)).toMatch(/^CHAT_DRAFT_ONLY/);
    expect(existsSync(marker)).toBe(false);
  });
  const allowed: Array<[string, string]> = [
    ["出稿", `node ${SKILL}/draft.mjs --manifest .ui-refinement-runs/ui-20261216-1300-ab12/proto/manifest.json`],
    ["起演示页面", `node ${SKILL}/start-target.mjs --app web --run ui-20261216-1300-ab12`],
    ["导出真实页面到草稿区", `node ${SKILL}/capture-page.mjs --run ui-20261216-1300-ab12 --route "#/" --out .ui-refinement-runs/ui-20261216-1300-ab12/proto/real-list.html`],
    ["出稿脚本查看帮助", `node ${SKILL}/capture-page.mjs --help`],
    ["出稿脚本简短帮助", `node ${SKILL}/draft.mjs -h`],
    ["读风格", `node ${SKILL}/style.mjs read --app web`],
    ["风格体检", `node ${SKILL}/style.mjs audit --app web 2>&1 | tail -20`],
    ["定位应用", `cd ${repo} && node ${SKILL}/resolve-target.mjs --hint 设置页`],
    ["仓库里的同一份技能脚本", "node skills/platform/ui-design-refinement/scripts/preview.mjs build --run ui-20261216-1300-ab12"],
    ["只读命令", "ls -la apps/web/public | head -20; git status --short; git log --oneline -5"],
    ["Git 工作区列表", "git worktree list --porcelain -z"],
    ["Git 分支列表", "git branch; git branch -avv; git branch --show-current; git branch --list 'pi/*' --format='%(refname:short)'"],
    ["隔离 Python 读取日志", `python3 -I -S -B -c 'print(open("logs/runtime.log", "r", encoding="utf-8").read())'`],
    ["隔离 Python JSON 分析", `python3 -ISB -c 'import json; data = json.load(open("session.json")); print(json.dumps(data.get("events", []), ensure_ascii=False))'`],
    ["隔离 Python JSONL 分析", `python3 -ISB -c 'import json\nwith open("session.jsonl", mode="r") as f:\n for line in f:\n  item = json.loads(line)\n  if item.get("error"):\n   print(item["error"])'`],
    ["隔离 Python 使用 isinstance / lambda 排序与计数", `python3 -I -S -B -c 'import json\nwith open("bindings.json") as f:\n data = json.load(f)\nitems = data if isinstance(data, list) else list(data.values())\nag = [b for b in items if isinstance(b, dict) and b.get("mode") == "chat"]\nag.sort(key=lambda x: str(x.get("createdAt") or ""), reverse=True)\nn = 0\nfor b in ag[:5]:\n n += 1\n print(n, b.get("title"))'`],
    ["现代网页写法只读查询", `node ${MWG} search "dialog animation"`],
    ["现代网页写法取全文与目录", `node ${MWG} retrieve "forms,css"; node ${MWG} list --categories; node ${MWG} status --json`],
    ["现代网页写法只读扫描与基线统计", `node ${MWG} scan apps/web/public/app.js; node ${MWG} baseline --app web; node ${MWG} --help`],
    ["现代网页写法主入口只读查询", `node scripts/design-mwg.mjs search "dialog"; node scripts/design-mwg.mjs retrieve forms; node scripts/design-mwg.mjs status --json`],
    ["grep / sed -n 读文件", "grep -rn token apps/web/public/styles.css | head; sed -n '1,40p' apps/web/public/styles.css"],
    ["在草稿区建目录、复制文件", "mkdir -p .ui-refinement-runs/ui-20261216-1300-ab12/proto && cp apps/web/public/styles.css .ui-refinement-runs/ui-20261216-1300-ab12/proto/"],
    ["输出重定向到草稿区或丢弃", `node ${SKILL}/draft.mjs --manifest m.json > .ui-refinement-runs/log.txt 2>/dev/null`],
    ["删草稿区里的旧稿", "rm -rf .ui-refinement-runs/ui-20261216-1300-ab12/proto/old"],
    ["限时包装的只读搜索", "gtimeout 120 grep -rn token apps/web/public | head -20"],
    ["timeout 带选项", "timeout -s KILL 30s rg -n token apps && timeout --preserve-status 5 git log --oneline -3"],
    ["限时包装出稿脚本", `timeout 300 node ${SKILL}/draft.mjs --manifest m.json`],
    ["sqlite3 只读查询", `sqlite3 -readonly data/app.db "SELECT id, name FROM reports LIMIT 5"`],
    ["sqlite3 只读 schema 查询", `sqlite3 -readonly -json data/app.db "PRAGMA table_info(reports)"`],
    ["sqlite3 只读点命令列表", `sqlite3 -readonly data/app.db ".tables"`],
    ["进程与端口排查", "ps aux | head -20; lsof -i :8780 | head"],
    ["查看环境变量", "env | grep -i home; printenv PATH"],
    ["curl 本机只读 GET", "curl -sS http://127.0.0.1:8780/api/health"],
    ["curl 明确 GET 与 localhost", "curl -s -X GET http://localhost:5173/ | head"],
    ["curl HEAD 与 IPv6 本机", "curl -I http://[::1]:8780/"],
  ];
  it.each(allowed)("放行：%s", (_name, command) => { expect(bash(command)).toBeUndefined(); });

  const denied: Array<[string, string, RegExp]> = [
    ["重定向写代码文件", "echo x > apps/web/public/a.ts", /输出重定向/],
    ["追加写文件", "cat a >> AGENTS.md", /输出重定向/],
    ["git 提交", "git commit -am x", /git commit 不是只读/],
    ["git 指定配置", "git -c core.pager=x log", /git 不能改配置/],
    ["Git 建分支", "git branch new-branch", /git branch 不是只读/],
    ["Git 删分支", "git branch -D topic", /git branch 不是只读/],
    ["Git 列表夹带重命名", "git branch --list -m old new", /git branch 不是只读/],
    ["Git 增加 worktree", "git worktree add /tmp/other", /git worktree 不是只读/],
    ["Git 清理 worktree", "git worktree prune", /git worktree 不是只读/],
    ["Python 未隔离启动", `python3 -c 'print(open("session.json").read())'`, /Python 只能用/],
    ["Python 执行文件", "python3 -ISB script.py", /Python 只能用/],
    ["Python 模块执行", "python3 -ISB -m http.server", /Python 只能用/],
    ["Python 写入模式", `python3 -ISB -c 'open("apps/x.js", "w").write("x")'`, /Python 只能用/],
    ["Python 关键词写模式", `python3 -ISB -c 'open("apps/x.js", mode="a")'`, /Python 只能用/],
    ["Python 输出文件", `python3 -ISB -c 'print("x", file=open("apps/x.js"))'`, /Python 只能用/],
    ["Python 执行命令", `python3 -ISB -c 'import os; os.system("touch marker")'`, /Python 只能用/],
    ["Python 自定义 opener", `python3 -ISB -c 'open("x", opener=print)'`, /Python 只能用/],
    ["Python 重绑内建函数", `python3 -ISB -c 'print = open; print("x", "w")'`, /Python 只能用/],
    ["Python 间接重绑模块", `python3 -ISB -c 'import json; (json.load,) = (open,); json.load("x", "w")'`, /Python 只能用/],
    ["Python 动态执行", `python3 -ISB -c 'eval("1")'`, /Python 只能用/],
    ["Python 回调执行", `python3 -ISB -c 'sorted(["open(1)"], key=eval)'`, /Python 只能用/],
    ["Python 回调打开文件", `python3 -ISB -c 'sorted([".env"], key=open)'`, /Python 只能用/],
    ["Python lambda 重绑受保护名", `python3 -ISB -c 'sorted([1], key=lambda open: open)'`, /Python 只能用/],
    ["Python lambda 内调用 eval", `python3 -ISB -c 'sorted(["1"], key=lambda x: eval(x))'`, /Python 只能用/],
    ["Python lambda 写入文件", `python3 -ISB -c 'sorted(["a"], key=lambda x: open("out.txt", "w"))'`, /Python 只能用/],
    ["Python 直接调用 lambda", `python3 -ISB -c '(lambda x: x)(1)'`, /Python 只能用/],
    ["Python 动态路径", `python3 -ISB -c 'p = "session.json"; print(open(p).read())'`, /Python 只能用/],
    ["Python 密钥读取", `python3 -ISB -c 'print(open(".env").read())'`, /涉及密钥/],
    ["Python 额外脚本参数", `python3 -ISB -c 'print(1)' script.py`, /Python 只能用/],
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
    ["草稿区里伪造的现代网页写法脚本", "node .ui-refinement-runs/x/skills/platform/modern-web-guidance/mwg.mjs search dialog", /草稿目录里的脚本/],
    ["草稿区里伪造的 design-mwg 脚本", "node .ui-refinement-runs/x/scripts/design-mwg.mjs search dialog", /草稿目录里的脚本/],
    ["现代网页写法禁止 --write", `node ${MWG} baseline --app web --write`, /mwg\.mjs 在问答阶段不能 --write/],
    ["现代网页写法主入口禁止 --write", "node scripts/design-mwg.mjs baseline --app web --write", /mwg\.mjs 在问答阶段不能 --write/],
    ["现代网页写法禁止未知子命令", `node ${MWG} install`, /mwg\.mjs 在问答阶段只允许只读子命令/],
    ["问答阶段禁止直接运行 runtime-record.mjs 并指向业务网关", "node /Users/x/.pi-agent-gui/current/scripts/runtime-record.mjs --context /tmp/ctx.json", /local\.notes\.entries/],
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
    ["curl 写接口仍拒绝", "curl -X POST http://127.0.0.1:8780/api/x", /curl 只允许只读 GET/],
    ["curl 发送数据仍拒绝", "curl -d 'x=1' http://127.0.0.1:8780/api/x", /curl 只允许只读 GET/],
    ["curl 访问外网拒绝", "curl -s https://example.com/", /curl 只允许访问本机地址/],
    ["curl 写文件拒绝", "curl -s -o .ui-refinement-runs/a.txt http://127.0.0.1:8780/", /curl 只允许只读 GET/],
    ["sqlite3 缺少只读参数", `sqlite3 data/app.db "SELECT 1"`, /sqlite3 只允许用 -readonly/],
    ["sqlite3 拒绝写入 SQL", `sqlite3 -readonly data/app.db "DELETE FROM reports"`, /sqlite3 只允许 SELECT/],
    ["sqlite3 拒绝改 PRAGMA", `sqlite3 -readonly data/app.db "PRAGMA journal_mode=WAL"`, /sqlite3 只允许只读 PRAGMA/],
    ["sqlite3 拒绝危险点命令", `sqlite3 -readonly data/app.db ".shell rm -rf apps"`, /sqlite3 不能执行/],
    ["env 不能借壳执行命令", "env rm -rf apps", /env 只允许查看环境变量/],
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

describe("Codex 问答出稿：补丁写文件、钩子、到沙箱外执行", () => {
  const patch = (...files: string[]) => ["*** Begin Patch", ...files, "*** End Patch"].join("\n");
  it("apply_patch：补丁里每个文件都在草稿目录才放行（增、改、删、挪）", () => {
    expect(chatDraftGoverns("apply_patch")).toBe(true);
    expect(chatDraftViolation("apply_patch", { command: patch("*** Add File: .ui-refinement-runs/r1/proto/a.html", "+<p>稿</p>") }, ctx())).toBeUndefined();
    expect(chatDraftViolation("apply_patch", { command: patch(`*** Update File: ${join(draftDir, "r1/proto/a.html")}`, "*** Move to: .ui-refinement-runs/r1/proto/b.html", "@@", "-a", "+b", "*** Delete File: .ui-refinement-runs/r1/old.html") }, ctx())).toBeUndefined();
  });
  it("apply_patch：只要有一个文件在草稿目录外就整个拒绝；读不出文件头也拒绝", () => {
    for (const files of [
      ["*** Add File: apps/web/public/x.js", "+x"],
      ["*** Add File: .ui-refinement-runs/r1/a.html", "+ok", "*** Update File: AGENTS.md", "@@", "+x"],
      ["*** Update File: .ui-refinement-runs/r1/a.html", "*** Move to: apps/web/public/a.html"],
      ["*** Delete File: .ui-refinement-runs/../package.json"],
      ["*** Add File: .ui-refinement-runs", "+x"],
      ["*** Add File: $HOME/x", "+x"]
    ]) expect(chatDraftViolation("apply_patch", { command: patch(...files) }, ctx()), files.join(" | ")).toMatch(/^CHAT_DRAFT_ONLY/);
    expect(chatDraftViolation("apply_patch", { command: "随便一段不是补丁的文字" }, ctx())).toMatch(/没有文件头/);
    expect(chatDraftViolation("apply_patch", {}, ctx())).toMatch(/补丁内容为空/);
    // 补丁正文里（带 + 前缀）的同名字样不算文件头
    expect(chatDraftViolation("apply_patch", { command: patch("*** Add File: .ui-refinement-runs/r1/a.md", "+*** Add File: apps/web/x.js") }, ctx())).toBeUndefined();
  });
  it("apply_patch：Codex 私有记忆目录里的 .md 允许新增和修改，禁止删除、移出、改非 .md 或 .git", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "chat-draft-codex-mem-")));
    const mem = join(home, ".codex/memories");
    mkdirSync(join(mem, "extensions/ad_hoc/notes"), { recursive: true });
    try {
      const mctx = { cwd: repo, draftDir, memoryDirs: [mem] };
      expect(chatDraftViolation("apply_patch", { command: patch(`*** Add File: ${join(mem, "extensions/ad_hoc/notes/20261227-low-fidelity.md")}`, "+低保真图至少出 3 个不同方向") }, mctx)).toBeUndefined();
      expect(chatDraftViolation("apply_patch", { command: patch(`*** Update File: ${join(mem, "MEMORY.md")}`, "@@", "+规则") }, mctx)).toBeUndefined();
      expect(chatDraftViolation("apply_patch", { command: patch(`*** Update File: ${join(mem, "a.md")}`, `*** Move to: ${join(mem, "b.md")}`, "@@", "+x") }, mctx)).toBeUndefined();
      // 删除、移出记忆目录、非 .md、.git 目录、未传 memoryDirs 一律拒绝
      for (const files of [
        [`*** Delete File: ${join(mem, "MEMORY.md")}`],
        [`*** Add File: ${join(mem, "state.sqlite")}`, "+x"],
        [`*** Add File: ${join(mem, ".git/config.md")}`, "+x"],
        [`*** Update File: ${join(mem, "a.md")}`, `*** Move to: ${join(home, ".codex/auth.json")}`],
        [`*** Add File: ${join(home, ".codex/config.toml")}`, "+x"],
      ]) expect(chatDraftViolation("apply_patch", { command: patch(...files) }, mctx), files.join(" | ")).toMatch(/^CHAT_DRAFT_ONLY/);
      expect(chatDraftViolation("apply_patch", { command: patch(`*** Add File: ${join(mem, "MEMORY.md")}`, "+x") }, ctx())).toMatch(/^CHAT_DRAFT_ONLY/);
      // 钩子与 CLI 传参同样放行记忆目录 .md，拒绝删除与源码
      expect(codexDraftHookViolation({ tool_name: "apply_patch", tool_input: { command: patch(`*** Add File: ${join(mem, "extensions/ad_hoc/notes/n.md")}`, "+x") }, cwd: repo }, draftDir, [mem])).toBeUndefined();
      expect(codexDraftHookViolation({ tool_name: "apply_patch", tool_input: { command: patch(`*** Delete File: ${join(mem, "MEMORY.md")}`) }, cwd: repo }, draftDir, [mem])).toMatch(/^CHAT_DRAFT_ONLY/);
      const HOOK = fileURLToPath(new URL("../src/chat-draft-codex-hook.mjs", import.meta.url));
      const allowedHook = spawnSync(process.execPath, [HOOK, draftDir, mem], { input: JSON.stringify({ tool_name: "apply_patch", tool_input: { command: patch(`*** Add File: ${join(mem, "extensions/ad_hoc/notes/n.md")}`, "+x") }, cwd: repo }), encoding: "utf8" });
      expect(allowedHook.status).toBe(0);
      expect(allowedHook.stdout).toBe("{}");
      const deniedHook = spawnSync(process.execPath, [HOOK, draftDir, mem], { input: JSON.stringify({ tool_name: "apply_patch", tool_input: { command: patch(`*** Delete File: ${join(mem, "MEMORY.md")}`) }, cwd: repo }), encoding: "utf8" });
      expect(deniedHook.status).toBe(0);
      expect(JSON.parse(deniedHook.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  it("钩子判断：Bash 套命令规则、apply_patch 套补丁规则、MCP 工具不管；换了名字但带 command 的照命令判断", () => {
    const hook = (tool_name: string, tool_input: unknown) => codexDraftHookViolation({ tool_name, tool_input, cwd: repo }, draftDir);
    expect(hook("Bash", { command: "echo ok > .ui-refinement-runs/a.txt" })).toBeUndefined();
    expect(hook("Bash", { command: "echo bad > apps/web/public/x.js" })).toMatch(/^CHAT_DRAFT_ONLY/);
    expect(hook("Bash", { command: "curl -s http://127.0.0.1:8780/api/health" })).toBeUndefined();
    expect(hook("Bash", { command: "curl -X POST http://127.0.0.1:8780/api/health" })).toMatch(/curl 只允许只读 GET/);
    expect(hook("apply_patch", { command: patch("*** Add File: apps/web/public/x.js", "+x") })).toMatch(/不能改 apps\/web\/public\/x\.js/);
    expect(hook("apply_patch", { command: patch("*** Add File: .ui-refinement-runs/a.html", "+x") })).toBeUndefined();
    expect(hook("mcp__platform_browser__browser", { action: "open", command: "x" })).toBeUndefined();
    expect(hook("exec_command", { command: "rm -rf apps" })).toMatch(/^CHAT_DRAFT_ONLY/);
    expect(hook("exec_command", { command: ["rm", "-rf", "apps"] })).toMatch(/命令为空/);
    expect(hook("view_image", { path: "a.png" })).toBeUndefined();
  });
  it("钩子脚本：拒绝时输出 deny，放行输出 {}；输入读不懂或没给草稿目录按失败退出", () => {
    const HOOK = fileURLToPath(new URL("../src/chat-draft-codex-hook.mjs", import.meta.url));
    const run = (input: string, args = [draftDir]) => spawnSync(process.execPath, [HOOK, ...args], { input, encoding: "utf8" });
    const ok = run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls apps" }, cwd: repo }));
    expect(ok.status).toBe(0); expect(ok.stdout).toBe("{}");
    const no = run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "git commit -am x" }, cwd: repo }));
    expect(no.status).toBe(0);
    expect(JSON.parse(no.stdout).hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(JSON.parse(no.stdout).hookSpecificOutput.permissionDecisionReason).toMatch(/^CHAT_DRAFT_ONLY/);
    expect(run("不是 JSON").status).toBe(2);
    expect(run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: repo }), []).status).toBe(2);
  });
  it("到沙箱外执行：只批导出真实页面和停预览这两条（Codex 包的 zsh -lc 外壳照认）", () => {
    const esc = (command: unknown) => chatDraftEscalationAllowed(command, ctx());
    const capture = `node ${SKILL}/capture-page.mjs --run ui-20261216-1300-ab12 --route "#/" --out .ui-refinement-runs/ui-20261216-1300-ab12/proto/real.html`;
    const stop = `node ${SKILL}/start-target.mjs --stop --run ui-20261216-1300-ab12`;
    for (const c of [capture, stop, `/bin/zsh -lc '${capture}'`, `/bin/bash -c "${stop}"`, `timeout 120 ${capture}`, `${capture} 2>&1`]) expect(esc(c), c).toBe(true);
  });
  it("到沙箱外执行：其他脚本、接了别的命令、写到草稿区外、不是平台脚本的一律不批", () => {
    const esc = (command: unknown) => chatDraftEscalationAllowed(command, ctx());
    const capture = `node ${SKILL}/capture-page.mjs --run ui-20261216-1300-ab12 --out .ui-refinement-runs/r/real.html`;
    for (const c of [
      `node ${SKILL}/start-target.mjs --app heji-web --run ui-20261216-1300-ab12`,
      `node ${SKILL}/draft.mjs --manifest .ui-refinement-runs/r/proto/manifest.json`,
      `${capture} && touch apps/web/public/x.js`,
      `${capture}; curl http://127.0.0.1:8780/`,
      `/bin/zsh -lc '${capture} && rm -rf apps'`,
      `node ${SKILL}/capture-page.mjs --run ui-20261216-1300-ab12 --out apps/web/public/real.html`,
      `node ${SKILL}/capture-page.mjs --run ui-20261216-1300-ab12`,
      `node .ui-refinement-runs/skills/platform/ui-design-refinement/scripts/capture-page.mjs --out .ui-refinement-runs/r/a.html`,
      `node /tmp/capture-page.mjs --out .ui-refinement-runs/r/a.html`,
      `${capture} > apps/web/public/out.txt`,
      "touch apps/web/public/x.js", "git push", "ls", "", `node \`which x\`/capture-page.mjs --out .ui-refinement-runs/r/a.html`
    ]) expect(esc(c), c).toBe(false);
    expect(esc(undefined)).toBe(false);
    expect(esc(["node", "capture-page.mjs"])).toBe(false);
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
  it("没有草稿区：普通读取命令直接授权，写入与复合写命令仍拒绝", async () => {
    const gate = createPiToolGate("pi-read-only");
    expect(await gate(call("write", { path: ".ui-refinement-runs/x/a.html" }), ui)).toEqual({ block: true, reason: "Read-only conversation" });
    expect(await gate(call("bash", { command: "ls" }), ui)).toBeUndefined();
    for (const command of ["touch outside.txt", "ls; touch outside.txt", "cat .env"]) {
      expect(await gate(call("bash", { command }), ui)).toEqual({ block: true, reason: "Read-only conversation" });
    }
  });
  it("开了 Pi 自带记忆：问答阶段记忆工具直接放行（不依赖界面打磨草稿区开关）；没开记忆仍拒绝", async () => {
    const gate = createPiToolGate("pi-read-only", undefined, true, true, undefined, { cwd: repo, draftDir });
    for (const t of ["memory_add", "memory_replace", "memory_remove", "memory_search", "memory_fact_submit"]) expect(await gate(call(t, {}), ui), t).toBeUndefined();
    expect(await gate(call("skill_manage", {}), ui)).toMatchObject({ block: true });
    expect(await createPiToolGate("pi-read-only", undefined, true, false, undefined, { cwd: repo, draftDir })(call("memory_fact_submit", {}), ui)).toMatchObject({ block: true });
    // 不传草稿区（关闭界面打磨技能）：开启自带记忆的只读问答仍可读写记忆，同时 MWG 只读查询也放行
    const noDraftGate = createPiToolGate("pi-read-only", undefined, true, false);
    for (const t of ["memory_add", "memory_replace", "memory_remove", "memory_search"]) expect(await noDraftGate(call(t, {}), ui), t).toBeUndefined();
    expect(await noDraftGate(call("bash", { command: `node ${MWG} search "dialog"` }), ui)).toBeUndefined();
    expect(await noDraftGate(call("bash", { command: `node ${MWG} baseline --app web --write` }), ui)).toMatchObject({ block: true });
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
        expect(tools).not.toContain("write"); expect(tools).not.toContain("edit"); expect(tools).toContain("bash");
        const wrapped = await plain.wrap(process.execPath, ["-e", "require('node:fs').writeFileSync(process.argv[1], 'blocked')", join(workspace, "plain-write.js")]);
        await expect(promisify(execFile)(wrapped.command, wrapped.args, {cwd:workspace, env:{...plain.env, ...wrapped.env}})).rejects.toThrow();
        expect(existsSync(join(workspace, "plain-write.js"))).toBe(false);
      } finally { await plain.dispose(); }
    } finally { rmSync(d, { recursive: true, force: true }); }
  }, 30_000);
});
