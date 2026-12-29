import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { scanViolation, scanViolations } from "../src/scan-policy.mjs";
import { createPiToolGate } from "../src/pi-approval-extension.js";
import { preparePiChatBoundary } from "../src/pi-boundary.js";

/**
 * 根因核实（读取 scan-policy.mjs 与 error-stats/state.json 的 2026-12-03 失败样例）：
 * - SCAN_TOO_BROAD 判定：按命令段识别 find/grep/rg/du 等扫描器；起点做 ~/$HOME/${HOME}
 *   与相对路径、.. 的词法归一化，只在整盘/系统根、家目录根本身、当前工作区 roots 或小临时目录
 *   （/tmp 等）分类；工作区外起点拒绝。检查本身不执行 shell，也不展开 glob 或任意 shell 变量。
 * - 限时逃生口：TIMED 在 scanViolations 入口命中即整条放行，覆盖 timeout/gtimeout/gtime <秒>
 *   与 perl 的 alarm <秒>；escapeHint 只列 PATH 中实际存在的计时命令，perl alarm 对应 alarm 分支。
 * - 结论：拦截属设计意图，未发现「展开后仍在 workspace 内却被误判」的 bug。本次只收紧不放宽：
 *   移除 6d98 新增的 slots/data/外部具体子目录豁免（它们会放行 E2/E4/E5），不为工作区外路径
 *   新增任何白名单；同时修正 cd --/-P 目标解析与嵌套 shell 未继承 cd 后 cwd 的绕过。
 */
/** 会话在自己的 worktree 里：仓库内可以随便扫，家目录其他地方不行。 */
const wt = { cwd: "/Users/example/Documents/pi-agent/.pi-worktrees/rt-1", allow: "/Users/example/Documents/pi-agent/.pi-worktrees/rt-1", repoRoot: "/Users/example/Documents/pi-agent" };
const home = homedir();
const slot = `${home}/.pi-agent-gui/slots/blue`;
const data = `${home}/.pi-agent-gui/data`;
const bash = (command: string) => ({ toolName: "bash", input: { command } });

/** E1–E5 为 error-stats/state.json 2026-12-03 真实 SCAN_TOO_BROAD 样例命令。 */
const realCommands: Array<[string, string]> = [
  [
    "E1 多根 find",
    String.raw`ls -d /Users/example/.pi-agent-gui/data/*/ 2>/dev/null | head -30; find /Users/example/.pi-agent-gui /Users/example/.pi /Users/example/.claude -path '*node_modules' -prune -o \( -name '*20f32b32-c417-41a8-adb9-d1ae8ca5209b*' -o -name '*rt-45d91d2297ea4a31*' \) -print 2>/dev/null | head -20`,
  ],
  [
    "E2 读 slots/blue skill 脚本目录",
    String.raw`ls -la /Users/example/.pi-agent-gui/slots/blue/skills/platform/ui-design-refinement/scripts/ | grep -E "draft|marks|preview"; echo "--- slot 门禁 ---"; grep -c "UI_DRAFT_INTENT\|UI_PREVIEW_SCHEMA_VERSIONS" /Users/example/.pi-agent-gui/slots/blue/packages/runtime-sessions/src/ui-report-check.ts 2>/dev/null || grep -rl "UI_DRAFT_INTENT" /Users/example/.pi-agent-gui/slots/blue 2>/dev/null | head -3`,
  ],
  [
    "E3 data 目录递归 grep",
    String.raw`cd /Users/example/.pi-agent-gui/data; grep -rl "rt-e46abc9503084cec" --include="*.json*" . 2>/dev/null | head -5; grep -rhn "record-capture.mjs" --include="*.jsonl" . 2>/dev/null | grep "rt-e46abc\|115f2c2e" | head -2 | cut -c1-600`,
  ],
  [
    "E4 grep slots/blue/skills/platform",
    String.raw`grep -rn "gui-backup-cn" /Users/example/.pi-agent-gui/slots/blue/skills/platform/ 2>/dev/null | head -20; ls /Users/example/.pi-agent-gui/slots/blue/skills/platform/`,
  ],
  [
    "E5 grep ~/.pi-agent-gui/*.json",
    String.raw`ls ~/.pi-agent-gui 2>/dev/null | head; ls ~/.pi-agent-gui/*.env ~/.pi-agent-gui/config* 2>/dev/null | head; grep -rl "GUI_PASSWORD\|PI_WEB_PASSWORD\|password" ~/.pi-agent-gui/*.json ~/.pi-agent-gui/*.env 2>/dev/null | head`,
  ],
];

describe("长命令扫描守卫", () => {
  const denied: Array<[string, string]> = [
    // 真实事故：整台机器 home 递归 find，会话白等 76 分钟
    ["整盘 find 家目录（2026-11-14 事故原样）", "find /Users/example -maxdepth 4 -name \"fontTools\" -type d 2>/dev/null | head -5"],
    ["ls 拼 find 的家目录探测", "ls /opt/homebrew/lib/python3*/site-packages | head; find /Users/example -maxdepth 4 -name fontTools"],
    ["find ~ 无深度上限", "find ~ -name '*.ts'"],
    ["find $HOME", "find $HOME -type d -name node_modules"],
    ["find 根目录", "find / -name foo"],
    ["find 家目录（带 maxdepth 也不放行）", "find /Users/example -maxdepth 2 -name x"],
    ["find 家目录深处无深度上限", "find /Users/example/Library -name x"],
    ["find 家目录深处深度过大", "find /Users/example/Library -maxdepth 9 -name x"],
    ["find ~/Documents 子目录无上限", "find ~/Documents/notes -name '*.md'"],
    ["递归 grep 家目录", "grep -rn \"foo\" /Users/example"],
    ["递归 grep 家目录子目录", "grep -rn \"foo\" /Users/example/Documents"],
    ["grep -R 系统目录", "grep -R foo /Library"],
    ["rg 家目录子目录", "rg foo /Users/example/Library"],
    ["du 整个家目录", "du -sh /Users/example"],
    ["du 家目录子目录且无深度限制", "du /Users/example/Library"],
    ["cd 之后 grep 当前目录", "cd /Users/example/Library && grep -rn foo"],
    ["env/sudo 前置包装", "env FOO=1 find ~ -name x"],
    ["重定向目标不算扫描路径", "find /Users/example/Library -name x > /tmp/out.txt"],
    ["嵌套 shell 里的整盘扫描", "bash -lc \"find /Users/example -name x\""],
    ["sh -c 里的递归 grep", "sh -c 'grep -rn a /Users/example/Library'"],
    ["cd -- 后扫描工作区外", "cd -- /Users/example && grep -rn foo ."],
    ["cd -P 后扫描工作区外", "cd -P /Users/example && grep -rn foo ."],
    ["cd 后嵌套 shell 扫描工作区外", "cd /Users/example && bash -c 'grep -rn foo .'"]
  ];
  it.each(denied)("拒绝：%s", (_label, command) => {
    const reason = scanViolation("bash", { command }, wt);
    expect(reason).toContain("SCAN_TOO_BROAD");
  });

  const allowed: Array<[string, string]> = [
    ["工作区内相对路径 find", "find . -name x"],
    ["工作区内 grep", "grep -rn \"foo\" apps/web"],
    ["仓库内绝对路径 find", "find /Users/example/Documents/pi-agent/packages -name '*.ts'"],
    ["家目录子目录但带小深度", "find /Users/example/Library -maxdepth 3 -name x"],
    ["家目录子目录正好 5 层", "find /Users/example/Library -maxdepth 5 -name x"],
    ["临时目录", "find /tmp/scan -name x"],
    ["仓库内 du -sh node_modules", "du -sh /Users/example/Documents/pi-agent/node_modules"],
    ["非递归 grep", "grep -n foo package.json"],
    ["git grep 只扫仓库", "git grep -n foo"],
    ["回归测试命令", "npx vitest run apps/web/test/a.test.ts"],
    ["gtimeout 显式限时", "gtimeout 120 find ~ -name x"],
    ["perl alarm 显式限时", "perl -e 'alarm 60; exec @ARGV' find / -name x"],
    ["引号里的文本没被执行", "echo \"find ~ -name x\""],
    ["写入工具只带内容不跑命令", "find ~ -name y"]
  ];
  it.each(allowed)("放行：%s", (label, command) => {
    const input = label.startsWith("写入工具") ? { path: "notes.md", content: command } : { command };
    expect(scanViolation("bash", input, wt)).toBeUndefined();
  });

  describe("E1–E5 真实日志命令与工作区外路径仍被拦截", () => {
    it.each(realCommands)("%s 全部返回 SCAN_TOO_BROAD", (_label, command) => {
      const reason = scanViolation("bash", { command }, wt);
      expect(reason).toContain("SCAN_TOO_BROAD");
    });

    it.each([
      ["/Users/example 根", "grep -rn foo /Users/example"],
      ["~ 整树递归", "find ~ -name '*.json'"],
      ["slots 通配递归", "grep -rn foo ~/.pi-agent-gui/slots/*/skills/platform"],
      ["slots 具体子目录", `grep -rn foo ${slot}/skills/platform`],
      ["slots 根", `grep -rn foo ${home}/.pi-agent-gui/slots`],
      ["data 根", `grep -rn foo ${data}`],
      ["data 子目录", `find ${data}/apps/runtime-sessions -name '*.json'`],
      ["cd 后 data 递归", "cd ~/.pi-agent-gui/data && grep -rn foo ."],
      ["其他工作区外具体子目录", `grep -rn foo ${home}/Documents/project/src`],
      ["其他工作区外 rg", `rg foo ${home}/Documents/project/src`],
    ])("工作区外路径 %s 返回 SCAN_TOO_BROAD", (_label, command) => {
      expect(scanViolation("bash", { command }, wt)).toContain("SCAN_TOO_BROAD");
    });

    it.each([
      ["workspace 内 grep", `grep -rn scanViolation ${wt.cwd}/docs`],
      ["workspace 内相对 grep", "grep -rn scanViolation docs"],
      ["workspace 内 find", "find ./docs -maxdepth 3 -name '*.md'"],
      ["workspace 内 ls", "ls apps/web/src"],
      ["workspace 内 rg", "rg scanViolation packages/pi-runtime/src"],
      ["cd 到 workspace 子目录后 grep", `cd ${wt.cwd}/docs && grep -rn SKILL .`],
    ])("workspace 内等价写法仍放行：%s", (_label, command) => {
      expect(scanViolation("bash", { command }, wt)).toBeUndefined();
    });

    it("~ 展开后落在 workspace 内仍放行，不在 workspace 内仍拦截", () => {
      const homeRoot = join(home, "scan-workspace");
      expect(scanViolation("bash", { command: "grep -rn SKILL ~/scan-workspace/docs" }, { cwd: homeRoot })).toBeUndefined();
      expect(scanViolation("bash", { command: "grep -rn SKILL ~/other/docs" }, { cwd: homeRoot })).toContain("SCAN_TOO_BROAD");
    });

    it.each([
      ["cd -- 外部", "cd -- /Users/example && grep -rn foo ."],
      ["cd -P 外部", "cd -P /Users/example && grep -rn foo ."],
      ["外层 cd 后嵌套 shell", "cd /Users/example && bash -c 'grep -rn foo .'"],
      ["外层 cd 到 data 后嵌套 shell", `cd ${data} && bash -c 'grep -rl foo .'`],
    ])("cd 选项与嵌套 shell 不能绕过拦截：%s", (_label, command) => {
      expect(scanViolation("bash", { command }, wt)).toContain("SCAN_TOO_BROAD");
    });

    it("扫描规则放行后仍经过只读自动授权与写入闸门", async () => {
      const ctx = { hasUI: false, ui: { confirm: async () => false } };
      const gate = createPiToolGate("pi-read-only");
      // 合并线上自动授权后：简单只读 grep 直接授权；带管道/写入的复合命令仍被只读闸门拒绝。
      expect(await gate({ toolName: "bash", toolCallId: "scan-read", input: { command: "grep -rn SKILL apps/web" } }, ctx)).toBeUndefined();
      expect(await gate({ toolName: "bash", toolCallId: "scan-pipe", input: { command: "grep -rn SKILL apps/web | head" } }, ctx)).toEqual({ block: true, reason: "Read-only conversation" });
      expect(await gate({ toolName: "bash", toolCallId: "scan-write", input: { command: "grep -rn SKILL apps/web; touch changed.txt" } }, ctx)).toEqual({ block: true, reason: "Read-only conversation" });
    });
  });

  it("同一轮命令里多处命中只报一条，且能列出全部", () => {
    const command = "find / -name a; grep -rn b /Users/example/Library";
    expect(scanViolations("bash", { command }, wt)).toHaveLength(2);
    expect(scanViolation("bash", { command }, wt)).toBe(scanViolations("bash", { command }, wt)[0]);
  });

  it("拒绝原因给出当前工作区根绝对路径和可照抄的区内写法", () => {
    const reason = scanViolation("bash", { command: "find /Users/example -maxdepth 4 -name fontTools" }, wt) ?? "";
    expect(reason).toContain("command -v");
    expect(reason).toContain(`当前工作区根：${wt.cwd}`);
    expect(reason).toContain("替代命令模板：");
    expect(reason).toMatch(/cd -- '.*' && (?:find \.\/ -maxdepth 3|grep -rn .* \.\/)/);
    expect(reason).not.toContain("允许根：");
    expect(reason).not.toContain(".pi-agent-gui/slots");
    expect(reason).not.toContain(".pi-agent-gui/data");
  });

  it("限时提示只列 PATH 存在的命令，且每个文案命令名在源码 TIMED 分支中真实存在", () => {
    const source = readFileSync(new URL("../src/scan-policy.mjs", import.meta.url), "utf8");
    const timed = source.match(/^const TIMED = .*$/m)?.[0] ?? "";
    expect(timed).not.toBe("");
    const listedCommands = (reason: string) => {
      const hint = reason.match(/确实要跑就显式限时：(.+?)。/)?.[1] ?? "";
      expect(hint).not.toBe("");
      const names = hint.split(" 或 ").map((part) => part.trim().split(/\s+/)[0]);
      for (const name of names) {
        if (name === "perl") {
          expect(timed).toContain("alarm");
          expect(scanViolation("bash", { command: "perl -e 'alarm 120; exec @ARGV' find /Users/example -name x" }, wt)).toBeUndefined();
        } else {
          expect(timed).toContain(name);
          expect(scanViolation("bash", { command: `${name} 120 find /Users/example -name x` }, wt)).toBeUndefined();
        }
      }
      return names;
    };
    const savedPath = process.env.PATH;
    const bin = mkdtempSync(join(tmpdir(), "scan-path-"));
    try {
      process.env.PATH = bin;
      const reason = scanViolation("bash", { command: "find /Users/example -maxdepth 4 -name fontTools" }, wt) ?? "";
      expect(reason).not.toContain("gtimeout");
      expect(listedCommands(reason)).toEqual(["perl"]);
      expect(reason).toContain("perl -e 'alarm 120; exec @ARGV'");
      for (const timer of ["gtimeout", "timeout", "gtime"]) {
        writeFileSync(join(bin, timer), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        const withTimer = scanViolation("bash", { command: "find /Users/example -maxdepth 4 -name fontTools" }, wt) ?? "";
        expect(listedCommands(withTimer)).toEqual([timer, "perl"]);
        expect(withTimer).toContain(`${timer} 120`);
        rmSync(join(bin, timer), { force: true });
      }
    } finally {
      process.env.PATH = savedPath;
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it("报错里的替代命令可直接照抄执行且退出码为 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "scan-run-"));
    try {
      const commands = ["find / -name x", "grep -rn foo /Users/example", ...realCommands.map(([, command]) => command)];
      for (const command of commands) {
        const reason = scanViolation("bash", { command }, { cwd: dir }) ?? "";
        expect(reason).toContain(`当前工作区根：${dir}`);
        expect(reason).toContain("替代命令模板：");
        const replacement = reason.split("替代命令模板：")[1]?.trim() ?? "";
        expect(replacement).toContain(`cd -- '${dir}' && `);
        expect(scanViolation("bash", { command: replacement }, { cwd: dir })).toBeUndefined();
        const result = spawnSync("bash", ["-c", replacement], { cwd: dir, encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("拦截提示标明会话工作区并给出区内替代命令", () => {
    const replays = [
      ["E2 类形状", "cd /Users/example/notes && grep -rn boundary docs"],
      ["E5 类形状", `grep -rn boundary ${homedir()}/notes/project`],
      ["外部 find", "find /Users/example/notes -name '*.md'"],
      ["整盘 find", "find / -name '*.md'"],
      ["嵌套 shell", "bash -lc 'cd /Users/example/notes && rg boundary docs'"],
    ];
    it.each(replays)("%s：保留拒绝且替代命令回到初始工作区", (_label, command) => {
      const reason = scanViolation("bash", { command }, wt) ?? "";
      expect(reason).toContain("SCAN_TOO_BROAD");
      expect(reason).toContain(`当前工作区根：${wt.cwd}`);
      const replacement = reason.split("替代命令模板：")[1]?.trim() ?? "";
      expect(replacement).toContain(`cd -- '${wt.cwd}' && `);
      expect(replacement).toMatch(/(?:find \.\/ -maxdepth 3|grep -rn .* \.\/)/);
      expect(scanViolation("bash", { command: replacement }, wt)).toBeUndefined();
    });

    it.each([
      "/Users/example/Documents/pi-agent",
      `${homedir()}/.pi-agent-gui/slots/green`,
      `${homedir()}/.pi-agent-gui/current`,
      "/Users/example/work space/owner's repo/" + "long-name-".repeat(15),
    ])("根路径来自启动参数且不截断，模板安全引用：%s", (cwd) => {
      const reason = scanViolation("bash", { command: "find / -name x" }, { cwd }) ?? "";
      expect(reason).toContain(`当前工作区根：${cwd}`);
      const replacement = reason.split("替代命令模板：")[1]?.trim() ?? "";
      expect(replacement).toContain(`cd -- '${cwd.replace(/'/g, "'\\''")}' && `);
      expect(scanViolation("bash", { command: replacement }, { cwd })).toBeUndefined();
    });
  });

  it("门禁在放行判断之前拦下，不让命令进入执行", async () => {    const ctx = { hasUI: false, ui: { confirm: async () => false } };
    const blocked = await createPiToolGate("pi-ask")({ toolName: "bash", toolCallId: "c1", input: { command: "find /Users/example -maxdepth 4 -name fontTools" } }, ctx);
    expect(blocked).toMatchObject({ block: true });
    expect((blocked as { reason: string }).reason).toContain("SCAN_TOO_BROAD");
    // 允许的命令不在这一层被拒（pi-ask 后续才因为缺少审批 UI 拒绝，原因不同）
    const passthrough = await createPiToolGate("pi-ask")({ toolName: "bash", toolCallId: "c2", input: { command: "grep -rn foo apps/web" } }, ctx);
    expect(JSON.stringify(passthrough ?? {})).not.toContain("SCAN_TOO_BROAD");
  });

  it("守卫模块会随边界一起写进只读 guard 目录（否则运行时 import 失败）", async () => {
    const root = mkdtempSync(join(tmpdir(), "scan-guard-"));
    const workspace = join(root, "work"), guardDir = join(root, "guard");
    mkdirSync(workspace);
    const boundary = await preparePiChatBoundary({ workspace, runtimeRoot: join(root, "runtime"), guardDir, provider: "deepseek", mode: "pi-native" });
    try {
      const source = readFileSync(new URL("../src/scan-policy.mjs", import.meta.url), "utf8");
      expect(readFileSync(join(guardDir, "scan-policy.mjs"), "utf8")).toBe(source);
      expect(readFileSync(join(guardDir, "screenshot-policy.mjs"), "utf8")).toContain("SCREENSHOT_TOOL_REQUIRED");
    } finally { await boundary.dispose(); rmSync(root, { recursive: true, force: true }); }
  });
});
