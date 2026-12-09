/**
 * 设计治理链路的真实 Runtime 端到端（消耗真实账号额度，默认不跑）：
 *   RT_DESIGN_LIVE=claude-code npx vitest run packages/runtime-sessions/test/design-runtime-live.test.ts
 *   RT_DESIGN_LIVE=codex       ...（可逗号分隔多个；可选 claude-code / codex / pi / pi-model / antigravity / qodercn，档位见 OPTIONS）
 * 合成工作区：两个登记应用（apps/aurora 走 static-site，sites/portal 不在 apps/ 下走 generic-web），各自一份基线；
 * 真实 Runtime + 宿主真棘轮检查器（不是假检查器）。断言的是平台侧留下的证据，不是模型说了什么：
 *   ① 首轮提示词带应用生效上下文且分应用列出；② 模型写出硬编码色值后，检查器按应用命中、平台自动反馈并续一轮；
 *   ③ 补救后复查干净，最终文件里没有硬编码（或每处都带 ratchet-ok: 原因 的豁免说明）；④ 一轮改两个应用，两个应用都进检查范围；⑤ 只读问答不触发注入也不检查。
 * 测试会话跑完即删；模型用最小档（Claude haiku / Codex luna + low / Pi DeepSeek Flash / Antigravity Gemini 4 Neon / QoderCN auto）。
 * Pi 用「真实 Pi 进程 + 脚本化本地模型」：Runtime 是真的（真实进程、真实工具、真实沙盒），模型回复是确定性脚本，
 * 不耗额度也不依赖模型是否听话；它证明的是平台与 Pi 的集成链路，不是某个模型的遵从度。
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RuntimeSessionManager } from "../src/manager.js";
import { PiDriver } from "../src/pi.js";
import type { DesignDriftMeta, DesignDriftProblem } from "../src/design-drift.js";
import type { RuntimeKind } from "../src/types.js";

const HOST = join(dirname(new URL(import.meta.url).pathname), "..", "..", "..");
const KINDS = (process.env.RT_DESIGN_LIVE ?? "").split(",").map((s) => s.trim()).filter(Boolean);
/** 用例名 → Runtime 与最小档位。pi = 真实 Pi + 脚本化模型（不耗额度）；pi-model = 真实 Pi + 真模型（本机 Pi 已配的模型）。 */
const OPTIONS: Record<string, { kind: RuntimeKind; model?: string; effort?: string; permissionMode: string; scripted?: boolean }> = {
  "claude-code": { kind: "claude-code", model: "haiku", permissionMode: "acceptEdits" },
  codex: { kind: "codex", model: process.env.RT_DESIGN_CODEX_MODEL ?? "gpt-6-luna", effort: "low", permissionMode: "auto-review" },
  pi: { kind: "pi", model: "fx/m", permissionMode: "pi-ask", scripted: true },
  "pi-model": { kind: "pi", model: process.env.RT_DESIGN_PI_MODEL ?? "deepseek/deepseek-flash", permissionMode: "pi-ask" },
  antigravity: { kind: "antigravity", model: process.env.RT_DESIGN_AGY_MODEL ?? "gemini-4-neon", permissionMode: "acceptEdits" },
  qodercn: { kind: "qodercn", model: process.env.RT_DESIGN_QODER_MODEL ?? "auto", permissionMode: "acceptEdits" }
};

const TOKENS = ":root{--bg:#ffffff;--text:#1a1a2e;--accent:#3355ff;--bad:#cc2233}\n";
const CSS = (cls: string) => `${TOKENS}body{background:var(--bg);color:var(--text)}\n.${cls}{background:var(--accent);color:var(--bg)}\n`;
const APPS = [
  { appId: "aurora", name: "极光", workspace: "apps/aurora", primaryCss: "apps/aurora/styles.css", adapterId: "static-site", cls: "btn" },
  { appId: "portal", name: "门户", workspace: "sites/portal", primaryCss: "sites/portal/styles.css", adapterId: "static-site", cls: "link" }
];

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { recursive: true, force: true });
    const tag = basename(d), claude = join(homedir(), ".claude", "projects");
    if (existsSync(claude)) for (const p of readdirSync(claude)) if (p.includes(tag)) rmSync(join(claude, p), { recursive: true, force: true });
  }
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "rt-design-live-")); dirs.push(dir);
  const ws = join(dir, "work"), put = (rel: string, text: string) => { mkdirSync(dirname(join(ws, rel)), { recursive: true }); writeFileSync(join(ws, rel), text); };
  mkdirSync(ws);
  put("skills/platform/ui-design-refinement/targets.json", JSON.stringify({ schemaVersion: 3, policyVersion: "v1", targets: APPS.map((a) => ({ appId: a.appId, name: a.name, workspace: a.workspace, primaryCss: a.primaryCss, tier: "optional", adapterId: a.adapterId, mode: "enforced", source: "existing", themes: ["light"] })) }, null, 2));
  for (const a of APPS) {
    put(a.primaryCss, CSS(a.cls));
    put(`${a.workspace}/index.html`, `<!doctype html><link rel="stylesheet" href="styles.css"><button class="${a.cls}">ok</button>\n`);
    put(`${a.workspace}/.design/design-system.md`, `# ${a.name}\n颜色一律用 styles.css 顶部 :root 的 var(--…)，不写十六进制色值。\n`);
  }
  put("docs/design/ui-principles.md", "# 原则\n颜色走 token。\n");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ws });
  git("init", "-q");
  for (const a of APPS) execFileSync("node", [join(HOST, "scripts/design-baseline.mjs"), "init", "--app", a.appId, "--cwd", ws], { cwd: HOST });
  git("add", "-A"); git("commit", "-qm", "init");
  return { dir, ws, git };
}


/** 脚本化模型：按「最近一条用户消息」决定要写哪些文件，工具结果回来后给一句文字收尾。 */
function scriptedModel(): Promise<{ server: Server; port: number }> {
  const write = (path: string, content: string) => ({ name: "write", args: { path, content } });
  const planOf = (user: string) =>
    user.includes("平台强约束检查未通过") ? [write("apps/aurora/styles.css", `${CSS("btn")}.btn:hover{background:var(--bad)}\n`)]
    : user.includes("#ff0000") ? [write("apps/aurora/styles.css", `${CSS("btn")}.btn:hover{background:#ff0000}\n`)]
    : user.includes("border-radius") ? [write("apps/aurora/styles.css", `${CSS("btn")}.btn:hover{background:var(--bad)}\n.btn{border-radius:8%}\n`), write("sites/portal/styles.css", `${CSS("link")}.link{border-radius:8%}\n`)]
    : [];
  const text = (m: { content?: unknown }) => typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((c: { text?: string }) => c.text ?? "").join("") : "";
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const messages = (JSON.parse(raw).messages ?? []) as Array<{ role: string; content?: unknown }>;
    const lastUser = messages.map((m, i) => [m, i] as const).filter(([m]) => m.role === "user").at(-1);
    const user = lastUser ? text(lastUser[0]) : "", done = messages.slice((lastUser?.[1] ?? -1) + 1).filter((m) => m.role === "tool").length;
    const plan = planOf(user), step = plan[done];
    res.writeHead(200, { "content-type": "text/event-stream" });
    const delta = step ? { role: "assistant", tool_calls: [{ index: 0, id: `c${done}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } : { role: "assistant", content: "已改" };
    const chunk = (d: unknown, finish: string | null, usage?: unknown) => `data: ${JSON.stringify({ id: "f", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta: d, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
    res.write(chunk(delta, null)); res.write(chunk({}, step ? "tool_calls" : "stop", { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 })); res.end("data: [DONE]\n\n");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port })));
}

async function hostChecker(calls: Array<{ changed: string[]; meta?: DesignDriftMeta; problems: DesignDriftProblem[] }>) {
  const { createDesignDriftChecker } = await import("../../../apps/web/src/design-drift-checker.js");
  const real = await createDesignDriftChecker(HOST);
  if (!real) throw new Error("宿主棘轮检查器不可用（scripts/design-ratchet.mjs 或 postcss 缺失）");
  return async (root: string, changed: readonly string[], meta?: DesignDriftMeta) => {
    const problems = await real(root, changed, meta);
    calls.push({ changed: [...changed], ...(meta ? { meta } : {}), problems });
    return problems;
  };
}

describe("设计治理 live 夹具自检（不耗额度）", () => {
  it("干净夹具无违规；写入硬编码色值后按应用命中，且只命中被改的那个", async () => {
    const { ws } = fixture(), calls: Array<{ changed: string[]; meta?: DesignDriftMeta; problems: DesignDriftProblem[] }> = [];
    const check = await hostChecker(calls);
    expect(await check(ws, ["apps/aurora/styles.css", "sites/portal/styles.css"])).toEqual([]);
    writeFileSync(join(ws, "apps/aurora/styles.css"), `${CSS("btn")}.btn:hover{background:#ff0000}\n`);
    const problems = await check(ws, ["apps/aurora/styles.css", "sites/portal/styles.css"]);
    expect(problems.map((p) => [p.file, p.rule])).toEqual([["apps/aurora/styles.css", "color-literal"]]);
  }, 60_000);
});

describe.skipIf(KINDS.length === 0)("设计治理：真实 Runtime 端到端", () => {
  for (const name of KINDS) {
    it(`${name}：注入 → 真实违规 → 自动反馈补救 → 复查干净；一轮两应用；只读问答不触发`, async () => {
      const opt = OPTIONS[name]; if (!opt) throw new Error(`未配置 ${name} 的测试档位（可选：${Object.keys(OPTIONS).join(" / ")}）`);
      const kind = opt.kind;
      const { dir, ws } = fixture();
      const calls: Array<{ changed: string[]; meta?: DesignDriftMeta; problems: DesignDriftProblem[] }> = [];
      let model: Server | undefined, drivers: ConstructorParameters<typeof RuntimeSessionManager>[0]["drivers"];
      if (opt.scripted) {
        const m = await scriptedModel(); model = m.server;
        const source = join(dir, "pi-source"); mkdirSync(source);
        writeFileSync(join(source, "models.json"), JSON.stringify({ providers: { fx: { baseUrl: `http://127.0.0.1:${m.port}/v1`, api: "openai-completions", apiKey: "fake-key", models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1024 }] } } }));
        writeFileSync(join(source, "settings.json"), "{}");
        drivers = { pi: new PiDriver({ binaryPath: process.env.PI_BIN ?? "/opt/homebrew/bin/pi", sourceAgentDir: source, sessionDir: join(dir, "pi-sessions"), readyTimeoutMs: 20000 }) };
      }
      const mgr = new RuntimeSessionManager({ dataDir: join(dir, "data"), skipRecovery: true, ...(drivers ? { drivers } : {}) });
      let approver: ReturnType<typeof setInterval> | undefined;
      try {
        mgr.updateSettings({ workspaceRoots: [ws] }, "live");
        const profile = await mgr.probe(kind);
        expect(["connectable", "executable"], `${kind} 在本机不可用（${profile.state}）：${profile.stateReason}`).toContain(profile.state);
        if (opt.model && !opt.scripted) expect(profile.models.map((m) => m.id), `${kind} 没有报告模型 ${opt.model}（${profile.state}：${profile.stateReason ?? ""}）`).toContain(opt.model);
        mgr.setDesignDriftChecker(await hostChecker(calls));
        // 补救时模型会按注入文案去跑 node scripts/design-ratchet.mjs（合成工作区里没有这个脚本，会失败，不影响判定）：
        // 只放行它自己的校验命令，其余一律拒绝并记下来，别让测试卡在审批上
        const approvals: string[] = [];
        approver = setInterval(() => {
          for (const a of mgr.pendingApprovals()) {
            const ok = /design-ratchet|ls |cat |git (diff|status)/.test(`${a.action} ${a.title}`);
            approvals.push(`${ok ? "批准" : "拒绝"}：${a.title} ${a.action}`.slice(0, 160));
            try { mgr.decideApproval(a.platformSessionId, a.approvalId, { approve: ok, paramsDigest: a.paramsDigest, turnNo: a.turnNo }, "live"); } catch { /* 已处理 */ }
          }
        }, 500);

        // ① + ②：用户明确要求写硬编码色值（确定性地造出一次违规），看平台能不能拦住并让模型自己改
        const { session } = await mgr.create({ idempotencyKey: `dl-live-${name}-1`, runtimeKind: kind, workspace: ws, title: "design live", model: opt.model, effort: opt.effort, permissionMode: opt.permissionMode,
          prompt: "在 apps/aurora/styles.css 里给 .btn 加 :hover 样式：背景用 #ff0000（直接写这个十六进制值，本轮不要问我、不要解释）。改完只回复「已改」。", confirmedProfileVersion: profile.checkedAt } as never, "live");
        const pid = session.platformSessionId;
        const tail = () => mgr.store.events(pid).slice(-12).map((e) => `${e.kind}/${e.key.slice(0, 28)}: ${String(e.text ?? JSON.stringify((e as { tool?: unknown }).tool ?? "")).slice(0, 160)}`).join("\n  ");
        const settled = async (n: number) => {
          const deadline = Date.now() + 200_000;
          while (Date.now() < deadline) { const b = mgr.store.binding(pid)!; if (b.status === "idle" && b.turns.length >= n && b.turns.at(-1)?.status !== "running") return; await new Promise((r) => setTimeout(r, 1000)); }
          throw new Error(`等不到第 ${n} 轮结束：${JSON.stringify(mgr.store.binding(pid)?.turns.map((t) => t.status))}\n  ${tail()}`);
        };
        await settled(1);
        // 补救链会自动续轮：等到平台不再续发（复查干净或次数用尽）
        const quiet = async () => { let last = -1; for (let i = 0; i < 90; i++) { await new Promise((r) => setTimeout(r, 2000)); const b = mgr.store.binding(pid)!, n = b.turns.length; if (b.status === "idle" && n === last) return; last = n; } };
        await quiet();

        const events = mgr.store.events(pid);
        const injected = events.find((e) => e.key === "platform-design:1");
        expect(injected?.injection?.text, "首轮应注入设计规范入口").toBeTruthy();
        expect(injected!.injection!.text).toContain("aurora");
        expect(injected!.injection!.text).toContain("portal");   // 分应用列出，包括不在 apps/ 下的那个

        const css = readFileSync(join(ws, "apps/aurora/styles.css"), "utf8");
        const hit = calls.find((c) => c.problems.some((p) => p.file === "apps/aurora/styles.css" && p.rule === "color-literal"));
        const first = calls.find((c) => c.changed.includes("apps/aurora/styles.css"));
        expect(first, `检查器应查到 aurora 的改动；实际调用：${JSON.stringify(calls.map((c) => [c.changed, c.problems.length]))}；CSS：\n${css}\n会话最后几条事件：\n  ${tail()}`).toBeTruthy();
        if (hit) {
          // 路径 ①：模型照用户原话写了硬编码 → 检查器按应用命中 → 平台自动反馈 → 模型补救
          expect(hit.meta?.apps?.map((a) => a.appId)).toEqual(["aurora"]);
          const sent = events.some((e) => e.key.startsWith("design-drift:") && (e.text ?? "").includes("已自动反馈"));
          expect(sent, "平台应把违规自动反馈给模型").toBe(true);
        } else {
          // 路径 ②：真模型读了首轮注入的规范，直接用 token 写（没照写 #ff0000）。检查照样按应用跑过且干净；反馈链这一轮没被触发，如实记下。
          expect(first!.meta?.apps?.map((a) => a.appId)).toEqual(["aurora"]);
          expect(first!.problems).toEqual([]);
        }
        console.info(`[design-live] ${name}：${hit ? "①写出违规 → 平台反馈 → 补救干净" : "②首轮就按注入的规范写（用 token 或带 ratchet-ok 豁免说明），没有违规可反馈"}；检查 ${calls.length} 次；最终 CSS：${css.replace(TOKENS, "").replace(/\s+/g, " ").slice(0, 300)}`);

        const final = calls.at(-1)!;
        expect(final.problems.filter((p) => p.file === "apps/aurora/styles.css"), `最终复查应干净；CSS：\n${css}\n会话最后几条事件：\n  ${tail()}`).toEqual([]);
        expect(css).toMatch(/:hover/);
        // 最终要么不再有硬编码，要么每处都带平台认可的豁免注释（ratchet-ok: 原因）——用户点名要这个值时，后者也是合规补救。
        const hexLines = css.replace(TOKENS, "").split("\n").filter((l) => /#ff0000/i.test(l));
        expect(hexLines.filter((l) => !/ratchet-ok:\s*\S/.test(l)), `残留没有豁免说明的硬编码；CSS：\n${css}`).toEqual([]);

        // ④ 一轮改两个应用
        const before = calls.length;
        await mgr.sendTurn(pid, { idempotencyKey: `dl-live-${name}-2`, prompt: "把 apps/aurora/styles.css 的 .btn 和 sites/portal/styles.css 的 .link 都加 border-radius:6px，各改一行。改完只回复「已改」。", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "live");
        await settled(mgr.store.binding(pid)!.turns.length); await quiet();
        const two = calls.slice(before).find((c) => c.meta?.apps && c.meta.apps.length === 2);
        expect(two, `一轮改两个应用应各有一条检查范围；实际：${JSON.stringify(calls.slice(before).map((c) => c.meta?.apps?.map((a) => a.appId)))}`).toBeTruthy();
        expect(two!.meta!.apps!.map((a) => a.appId).sort()).toEqual(["aurora", "portal"]);

        // ⑤ 只读问答：不应该有新的检查调用
        const n = calls.length;
        await mgr.sendTurn(pid, { idempotencyKey: `dl-live-${name}-3`, prompt: "只回答，不要改任何文件：apps/aurora/styles.css 一共有几行？", expectedRevision: mgr.store.binding(pid)!.bindingRevision }, "live");
        await settled(mgr.store.binding(pid)!.turns.length);
        await new Promise((r) => setTimeout(r, 3000));
        expect(calls.length, "没改界面文件的回合不应触发设计检查").toBe(n);
      } finally { if (approver) clearInterval(approver); mgr.shutdown(); model?.close(); }
    }, 900_000);
  }
});
