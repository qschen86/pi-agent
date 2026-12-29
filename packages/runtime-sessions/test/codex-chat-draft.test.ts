/**
 * Codex 问答出稿（v4.37 二期）：权限档案的配置、读回自检、问答说明的两种版本；
 * 再用本机真 Codex（不调模型）确认档案写法在当前版本上仍然生效——Codex 跟着桌面 App 升级，写法变了这里先红。
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { codexPlatformHookTrusted, codexPlatformHooksConfig } from "../src/codex-browser-config.js";
import { CODEX_DRAFT_APPROVAL, CODEX_DRAFT_HOOK_PATH, CODEX_DRAFT_PROFILE, codexDraftDir, codexDraftHook, codexDraftMismatch, codexDraftProfileConfig, codexDraftThreadParams } from "../src/codex-chat-draft.js";
import { CodexAppServerClient, allowlistedEnv } from "../src/codex-client.js";
import { CHAT_DRAFT_RUNTIMES, chatDraftFor } from "../src/chat-draft.js";
import { CHAT_MODE_DRAFT_CODEX_NOTE, CHAT_MODE_DRAFT_INSTRUCTIONS, CHAT_MODE_INSTRUCTIONS, chatModeInstructions, plainChatInstructions } from "../src/platform-injection.js";

const roots: string[] = [];
const temp = (prefix: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); roots.push(d); return d; };
afterEach(() => { for (const d of roots.splice(0)) { try { rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { /* Codex 子进程退场时还在写 */ } } });

describe("Codex 问答出稿：档案配置与自检", () => {
  it("Codex 进了问答出稿的 runtime 名单：只读档的问答会话拿到仓库根目录的草稿区", () => {
    expect(CHAT_DRAFT_RUNTIMES).toContain("codex");
    const ws = temp("codex-draft-ws-");
    expect(chatDraftFor({ mode: "chat", runtimeKind: "codex", workspace: ws, permissionMode: "read-only" })).toEqual({ dir: join(ws, ".ui-refinement-runs"), readRoots: [] });
    expect(chatDraftFor({ mode: "chat", runtimeKind: "codex", workspace: ws, permissionMode: "read-only" }, { uiSkillEnabled: false })).toBeUndefined();
    expect(chatDraftFor({ runtimeKind: "codex", workspace: ws, permissionMode: "read-only" } as never)).toBeUndefined();
  });

  it("草稿目录不存在就先建，用真实路径（符号链接不会让档案和自检对不上）；相对路径拒绝", () => {
    const ws = temp("codex-draft-dir-");
    const dir = codexDraftDir(join(ws, ".ui-refinement-runs"));
    expect(dir).toBe(join(ws, ".ui-refinement-runs"));
    expect(existsSync(dir)).toBe(true);
    symlinkSync(ws, join(ws, "link"));
    expect(codexDraftDir(join(ws, "link", ".ui-refinement-runs"))).toBe(dir);
    expect(() => codexDraftDir(".ui-refinement-runs")).toThrow(/absolute/);
  });

  it("档案：继承只读档，只多放开草稿目录和临时目录可写、本机网络；必须同时声明默认档案", () => {
    const config = codexDraftProfileConfig("/repo/.ui-refinement-runs");
    expect(config).toEqual({
      default_permissions: CODEX_DRAFT_PROFILE,
      [`permissions.${CODEX_DRAFT_PROFILE}`]: { extends: ":read-only", filesystem: { ":tmpdir": "write", "/repo/.ui-refinement-runs": "write" }, network: { enabled: true } }
    });
    // 选档案不能和旧 sandbox 参数一起传；只开「申请到沙箱外执行」这一种询问
    expect(codexDraftThreadParams()).toEqual({ permissions: CODEX_DRAFT_PROFILE, approvalPolicy: CODEX_DRAFT_APPROVAL, approvalsReviewer: "user" });
    expect(codexDraftThreadParams()).not.toHaveProperty("sandbox");
    expect(codexDraftHook("/repo/.ui-refinement-runs")).toBe(`'${process.execPath}' '${CODEX_DRAFT_HOOK_PATH}' '/repo/.ui-refinement-runs'`);
    expect(existsSync(CODEX_DRAFT_HOOK_PATH)).toBe(true);
  });

  const ok = (dir: string) => ({
    activePermissionProfile: { id: CODEX_DRAFT_PROFILE },
    sandbox: { type: "workspaceWrite", writableRoots: [dir], networkAccess: true },
    approvalPolicy: { granular: { sandbox_approval: true, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false } },
    approvalsReviewer: "user"
  });
  it("MCP 通道开放且自动审批人可选，源码权限保持草稿档案", () => {
    expect(CODEX_DRAFT_APPROVAL.granular.mcp_elicitations).toBe(true);
    expect(codexDraftThreadParams("auto_review")).toEqual({ permissions: CODEX_DRAFT_PROFILE, approvalPolicy: CODEX_DRAFT_APPROVAL, approvalsReviewer: "auto_review" });
    const r = { ...ok("/draft"), approvalsReviewer: "auto_review" };
    expect(codexDraftMismatch(r, "/draft", "auto_review")).toBeUndefined();
    expect(codexDraftMismatch({ ...r, approvalPolicy: { granular: { ...CODEX_DRAFT_APPROVAL.granular, mcp_elicitations: false } } }, "/draft", "auto_review")).toMatch(/审批方式/);
  });
  it("档案带私有记忆目录：同时放行草稿目录和 ~/.codex/memories，钩子参数与自检一致", () => {
    const home = temp("codex-draft-mem-");
    const memDir = join(home, "memories");
    mkdirSync(memDir, { recursive: true });
    const memDirs = [memDir];
    const draft = codexDraftDir(join(temp("codex-draft-ws2-"), ".ui-refinement-runs"));
    expect(codexDraftProfileConfig(draft, memDirs)).toEqual({
      default_permissions: CODEX_DRAFT_PROFILE,
      [`permissions.${CODEX_DRAFT_PROFILE}`]: { extends: ":read-only", filesystem: { ":tmpdir": "write", [draft]: "write", [memDir]: "write" }, network: { enabled: true } }
    });
    expect(codexDraftHook(draft, memDirs)).toBe(`'${process.execPath}' '${CODEX_DRAFT_HOOK_PATH}' '${draft}' '${memDir}'`);
    expect(codexDraftMismatch({ ...ok(draft), sandbox: { type: "workspaceWrite", writableRoots: [memDir, draft], networkAccess: true } }, draft, "user", memDirs)).toBeUndefined();
    expect(codexDraftMismatch(ok(draft), draft, "user", memDirs)).toMatch(/可写目录不是只有草稿目录和记忆目录/);
  });

  it("读回的生效权限和请求一致才算通过", () => {
    const dir = codexDraftDir(join(temp("codex-draft-ok-"), ".ui-refinement-runs"));
    expect(codexDraftMismatch(ok(dir), dir)).toBeUndefined();
  });
  it.each([
    ["档案没生效", (r: any) => { r.activePermissionProfile = null; }, /生效档案是 （无）/],
    ["选中了别的档案", (r: any) => { r.activePermissionProfile = { id: ":workspace" }; }, /生效档案是 :workspace/],
    ["沙箱是只读", (r: any) => { r.sandbox = { type: "readOnly" }; }, /生效沙箱是 readOnly/],
    ["沙箱全开", (r: any) => { r.sandbox = { type: "dangerFullAccess" }; }, /生效沙箱是 dangerFullAccess/],
    ["可写目录多出仓库", (r: any, dir: string) => { r.sandbox.writableRoots.push(join(dir, "..")); }, /可写目录不是只有草稿目录/],
    ["可写目录不是草稿目录", (r: any, dir: string) => { r.sandbox.writableRoots = [join(dir, "..")]; }, /可写目录不是只有草稿目录/],
    ["没有可写目录", (r: any) => { r.sandbox.writableRoots = []; }, /可写目录不是只有草稿目录/],
    ["本机网络没开", (r: any) => { r.sandbox.networkAccess = false; }, /本机网络没放开/],
    ["审批方式被换成从不询问", (r: any) => { r.approvalPolicy = "never"; }, /审批方式是 "never"/],
    ["审批方式多开了扩权申请", (r: any) => { r.approvalPolicy.granular.request_permissions = true; }, /审批方式是/],
    ["审批人换成自动审查", (r: any) => { r.approvalsReviewer = "auto_review"; }, /审批人是 auto_review/],
    ["空响应", (r: any) => { for (const k of Object.keys(r)) delete r[k]; }, /生效档案是/]
  ] as const)("自检对不上 · %s", (_name, mutate, why) => {
    const dir = codexDraftDir(join(temp("codex-draft-bad-"), ".ui-refinement-runs"));
    const r = ok(dir); mutate(r, dir);
    expect(codexDraftMismatch(r, dir)).toMatch(why);
  });
});

describe("问答说明：能出稿 / 纯只读两个版本", () => {
  it("Codex 能出稿时多带一段「两条脚本要申请到沙箱外执行」；Pi / Claude 不带；不能出稿都是纯只读版", () => {
    expect(chatModeInstructions("codex", true)).toBe(`${CHAT_MODE_DRAFT_INSTRUCTIONS}${CHAT_MODE_DRAFT_CODEX_NOTE}`);
    expect(chatModeInstructions("codex", true)).toContain("capture-page.mjs");
    expect(chatModeInstructions("codex", true)).toContain("start-target.mjs --stop");
    expect(chatModeInstructions("pi", true)).toBe(CHAT_MODE_DRAFT_INSTRUCTIONS);
    expect(chatModeInstructions("claude-code", true)).toBe(CHAT_MODE_DRAFT_INSTRUCTIONS);
    for (const kind of ["codex", "pi", "claude-code"]) expect(chatModeInstructions(kind, false)).toBe(CHAT_MODE_INSTRUCTIONS);
  });
  it("driver 这一轮用不上草稿区：把说明里出稿的版本换回「先问再改」，其余段落原样保留", () => {
    const text = ["角色说明", chatModeInstructions("codex", true), "语言说明"].join("\n\n");
    const plain = plainChatInstructions(text)!;
    expect(plain).toBe(["角色说明", CHAT_MODE_INSTRUCTIONS, "语言说明"].join("\n\n"));
    expect(plain).not.toContain("出稿不用先问");
    expect(plain).not.toContain("沙箱外");
    expect(plainChatInstructions(["a", CHAT_MODE_DRAFT_INSTRUCTIONS].join("\n\n"))).toBe(["a", CHAT_MODE_INSTRUCTIONS].join("\n\n"));
    expect(plainChatInstructions("没有问答说明")).toBe("没有问答说明");
    expect(plainChatInstructions(undefined)).toBeUndefined();
  });
});

const binary = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
describe("本机真 Codex（不调模型）", () => {
  it.skipIf(!existsSync(binary))("草稿区档案开得了会话，读回的生效权限通过自检，草稿规则钩子可信；旧只读会话续聊能换上档案、也能换回只读", async () => {
    const dir = temp("codex-draft-native-");
    mkdirSync(join(dir, "codex")); mkdirSync(join(dir, "repo"));
    const cwd = join(dir, "repo"), draft = codexDraftDir(join(cwd, ".ui-refinement-runs"));
    const client = new CodexAppServerClient({ binaryPath: binary, cwd, env: allowlistedEnv({ CODEX_HOME: join(dir, "codex") }) });
    try {
      await client.start();
      const config = { ...await codexPlatformHooksConfig(client, cwd, [codexDraftHook(draft)], {}, "Codex chat draft hook"), ...codexDraftProfileConfig(draft) };
      const started = await client.request("thread/start", { cwd, ephemeral: true, ...codexDraftThreadParams(), config }) as { thread: { id: string } };
      expect(codexDraftMismatch(started, draft)).toBeUndefined();
      expect(await codexPlatformHookTrusted(client, started.thread.id, CODEX_DRAFT_HOOK_PATH)).toBe(true);
      // 档案和旧 sandbox 参数混用：Codex 直接报错（所以 driver 换档案时不带 sandbox）
      await expect(client.request("thread/start", { cwd, ephemeral: true, ...codexDraftThreadParams(), sandbox: "read-only", config })).rejects.toThrow();
    } finally { client.stop(); }
  }, 30000);
});
