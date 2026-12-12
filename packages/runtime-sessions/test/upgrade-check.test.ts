import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalDecision, RuntimeDriver, StartTurnArgs, TurnHandle, TurnResult, TurnSink } from "../src/driver.js";
import { RuntimeSessionManager } from "../src/manager.js";
import { runSmoke, judge, type SmokeOutcome, type UpgradeCheckRecord } from "../src/upgrade-check.js";
import { FakeDriver, tick, until } from "./fake-driver.js";

/* ---------------- 冒烟执行器：脚本化 driver，逐步制造各种故障 ---------------- */

type Fault = "none" | "no-text" | "no-approval" | "no-exec" | "no-tool-event" | "interrupt-hangs" | "interrupt-rejected" | "interrupt-wrong-status" | "resume-forgets" | "quota" | "ends-before-interrupt";

class ScriptedDriver {
  readonly kind = "codex" as const;
  discarded: string[] = [];
  turns = 0;
  constructor(private fault: Fault, private outside: string) {}
  async discard(id: string) { this.discarded.push(id); }
  startTurn = async (args: StartTurnArgs, sink: TurnSink): Promise<TurnHandle> => {
    this.turns++;
    const f = this.fault;
    const nonce = /口令 (\w+)/.exec(args.prompt)?.[1] ?? /done-(\w+)/.exec(args.prompt)?.[1];
    const id = args.nativeSessionId ?? "thread-1";
    sink.nativeSession(id, { modelSource: "scripted" });
    sink.nativeTurn(`turn-${this.turns}`);
    let finish!: (r: TurnResult) => void;
    const done = new Promise<TurnResult>((r) => { finish = r; });
    const say = (text: string, key = `m${this.turns}`) => sink.event({ key, kind: "message", role: "assistant", text, availability: "recorded", source: "stream" } as never);
    const end = (status: TurnResult["status"], extra: Partial<TurnResult> = {}) => finish({ status, terminalObserved: true, ...extra });
    if (f === "quota" && this.turns === 1) { end("failed", { code: "usageLimitExceeded", reason: "You've hit your usage limit" }); return { done, interrupt: async () => {} }; }
    if (args.prompt.includes("记住口令")) {
      if (f !== "no-text") say("OK");
      this.remembered = /记住口令 (\w+)/.exec(args.prompt)![1]!;
      setTimeout(() => end("completed"), 5);
    } else if (args.prompt.includes("touch")) {
      const marker = /touch (\S+)/.exec(args.prompt)![1]!;
      const act = async () => {
        let allowed = true;
        if (f !== "no-approval") {
          const d: ApprovalDecision = await sink.approval({ nativeRequestId: "a1", kind: "command", title: "运行命令", action: `touch ${marker}`, scope: this.outside, source: "scripted" } as never);
          allowed = d.approve;
        }
        if (allowed && f !== "no-exec") { mkdirSync(join(marker, ".."), { recursive: true }); writeFileSync(marker, ""); }
        if (f !== "no-tool-event") sink.event({ key: "t1", kind: "tool", tool: { name: "shell", input: `touch ${marker}`, output: `done-${nonce}`, status: "completed" }, availability: "recorded", source: "stream" } as never);
        say(`done-${nonce}`);
        end("completed");
      };
      void act();
    } else if (args.prompt.includes("从 1 数到 800")) {
      say("1\n2\n3");
      if (f === "ends-before-interrupt") { setTimeout(() => end("completed"), 1); return { done, interrupt: async () => {} }; }
      return { done, interrupt: async () => {
        if (f === "interrupt-hangs") return;
        if (f === "interrupt-rejected") throw new Error("turn/interrupt 方法不存在");
        end(f === "interrupt-wrong-status" ? "failed" : "interrupted", f === "interrupt-wrong-status" ? { reason: "boom" } : {});
      } };
    } else if (args.prompt.includes("口令是什么")) {
      say(f === "resume-forgets" ? "我不记得了" : this.remembered ?? "?");
      setTimeout(() => end("completed"), 5);
    }
    return { done, interrupt: async () => { end("interrupted"); } };
  };
  remembered?: string;
}

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "upg-smoke-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const smoke = (fault: Fault) => {
  const d = new ScriptedDriver(fault, join(dir, "outside"));
  return runSmoke(d as unknown as RuntimeDriver, {
    nonce: "abc123", outsideBase: join(dir, "outside"), stepTimeoutMs: 300, firstTextTimeoutMs: 300, interruptSettleMs: 200,
    discard: (id) => d.discard(id)
  }).then((out) => ({ out, d }));
};
const byId = (o: SmokeOutcome, id: string) => o.steps.find((s) => s.id === id)!;

describe("升级自检冒烟：4 步各自判定", () => {
  it("全部正常 → passed，并清理原生会话", async () => {
    const { out, d } = await smoke("none");
    expect(out.steps.map((s) => `${s.id}:${s.status}`)).toEqual(["stream:pass", "tool:pass", "interrupt:pass", "resume:pass"]);
    expect(out.verdict).toBe("passed");
    expect(d.discarded.length).toBeGreaterThan(0);
  });
  it("回合结束却没有任何助手文字 → 流式步骤不兼容；后面没有可续接会话时续接不执行", async () => {
    const { out } = await smoke("no-text");
    expect(byId(out, "stream")).toMatchObject({ status: "fail" });
    expect(out.verdict).toBe("incompatible");
    expect(byId(out, "resume").status).toBe("skipped");
  });
  it("命令没有触发审批请求也没执行 → 工具步骤不兼容", async () => {
    const { out } = await smoke("no-exec");
    expect(byId(out, "tool").status).toBe("fail");
    const r = await smoke("no-approval");
    // 命令被沙箱直接放行（有执行、没审批）：核对不了审批链路，只算没能完成，不冤枉 runtime
    expect(byId(r.out, "tool")).toMatchObject({ status: "inconclusive" });
  });
  it("审批放行了但没有工具事件 → 工具步骤不兼容（事件格式变了）", async () => {
    const { out } = await smoke("no-tool-event");
    expect(byId(out, "tool")).toMatchObject({ status: "fail" });
    expect(byId(out, "tool").detail).toContain("工具事件");
  });
  it("发出中断后回合不收尾 / 中断被拒绝 / 以失败结束 → 中断步骤不兼容", async () => {
    for (const f of ["interrupt-hangs", "interrupt-rejected", "interrupt-wrong-status"] as const) {
      const { out } = await smoke(f);
      expect(byId(out, "interrupt").status, f).toBe("fail");
      expect(out.verdict, f).toBe("incompatible");
    }
  });
  it("回合在中断前自己结束 → 没能完成（不冤枉）", async () => {
    const { out } = await smoke("ends-before-interrupt");
    expect(byId(out, "interrupt").status).toBe("inconclusive");
    expect(out.verdict).toBe("inconclusive");
  });
  it("续接成功但丢了上下文 → 续接步骤不兼容", async () => {
    const { out } = await smoke("resume-forgets");
    expect(byId(out, "resume")).toMatchObject({ status: "fail" });
    expect(byId(out, "resume").detail).toContain("上下文");
  });
  it("额度用尽属于环境原因：没能完成，后面步骤不再消耗额度", async () => {
    const { out, d } = await smoke("quota");
    expect(out.verdict).toBe("inconclusive");
    expect(byId(out, "stream").status).toBe("inconclusive");
    expect(out.steps.slice(1).every((s) => s.status === "skipped")).toBe(true);
    expect(d.turns).toBe(1);
  });
  it("judge：有失败就是不兼容，只有没能完成就是没能完成", () => {
    const s = (status: "pass" | "fail" | "inconclusive" | "skipped") => ({ id: "stream" as const, label: "x", status, detail: "d", ms: 0 });
    expect(judge([s("pass"), s("inconclusive"), s("fail")]).verdict).toBe("incompatible");
    expect(judge([s("pass"), s("inconclusive")]).verdict).toBe("inconclusive");
    expect(judge([s("pass"), s("skipped")]).verdict).toBe("passed");
  });
});

/* ---------------- 管理器：何时触发、重试、通知 ---------------- */

describe("升级自检：管理器触发与通知", () => {
  let mdir: string;
  let codex: FakeDriver;
  let mgr: RuntimeSessionManager;
  const passed: SmokeOutcome = { verdict: "passed", steps: [{ id: "stream", label: "流式回复", status: "pass", detail: "ok", ms: 1 }], reason: "流式、工具与审批、中断、续接都正常" };
  const failed: SmokeOutcome = { verdict: "incompatible", steps: [{ id: "tool", label: "工具与审批", status: "fail", detail: "没有出现审批请求", ms: 1 }], reason: "工具与审批 未通过：没有出现审批请求" };
  const open: SmokeOutcome = { verdict: "inconclusive", steps: [], reason: "没能完成自检：额度用尽" };
  let outcomes: SmokeOutcome[];
  let smokeCalls: number;
  const events: Array<{ record: UpgradeCheckRecord; final: boolean; notify: boolean }> = [];
  const audit = () => readFileSync(join(mgr.store.dir, "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

  beforeEach(async () => {
    mdir = mkdtempSync(join(tmpdir(), "upg-mgr-"));
    codex = new FakeDriver("codex");
    outcomes = []; smokeCalls = 0; events.length = 0;
    mgr = new RuntimeSessionManager({
      dataDir: join(mdir, "data"), drivers: { codex }, skipRecovery: true,
      upgradeCheck: { retryMs: 30, kinds: ["codex"], smoke: async () => { smokeCalls++; return outcomes.shift() ?? passed; } }
    });
    mgr.on("upgrade-check", (e) => events.push(e));
    await mgr.probe("codex"); // 基线：fake-1
  });
  afterEach(async () => { mgr.shutdown(); await tick(30); rmSync(mdir, { recursive: true, force: true }); });

  it("版本号变了才自检；版本没变的重新探测不跑冒烟", async () => {
    await mgr.probe("codex");
    await tick(60);
    expect(smokeCalls).toBe(0);
    codex.binaryVersion = "fake-2";
    await mgr.probe("codex");
    await until(() => mgr.upgradeChecks().codex?.state === "done");
    const rec = mgr.upgradeChecks().codex!;
    expect(rec).toMatchObject({ from: "fake-1", to: "fake-2", verdict: "passed", attempt: 1, manual: false });
    expect(smokeCalls).toBe(1);
    expect(audit().find((a) => a.type === "runtime-upgrade-check")).toMatchObject({ runtimeKind: "codex", from: "fake-1", to: "fake-2", verdict: "passed" });
    // 通过只留痕，不通知
    expect(events.some((e) => e.notify)).toBe(false);
  });

  it("没通过：5 分钟（测试里 30ms）后自动再试一次，第二次仍不通过才通知，且只通知一次", async () => {
    outcomes = [failed, failed];
    codex.binaryVersion = "fake-2";
    await mgr.probe("codex");
    await until(() => mgr.upgradeChecks().codex?.state === "waiting-retry");
    expect(mgr.upgradeChecks().codex!.nextRetryAt).toBeTruthy();
    expect(events.some((e) => e.notify)).toBe(false);
    await until(() => mgr.upgradeChecks().codex?.state === "done");
    const rec = mgr.upgradeChecks().codex!;
    expect(rec).toMatchObject({ verdict: "incompatible", attempt: 2 });
    expect(smokeCalls).toBe(2);
    expect(events.filter((e) => e.notify)).toHaveLength(1);
  });

  it("第一次没通过、重试通过：最终通过，不推送", async () => {
    outcomes = [failed, passed];
    codex.binaryVersion = "fake-2";
    await mgr.probe("codex");
    await until(() => mgr.upgradeChecks().codex?.state === "done");
    expect(mgr.upgradeChecks().codex).toMatchObject({ verdict: "passed", attempt: 2 });
    expect(events.some((e) => e.notify)).toBe(false);
  });

  it("没能完成（额度、登录等）重试后仍没能完成：留痕但不推送，不算不兼容", async () => {
    outcomes = [open, open];
    codex.binaryVersion = "fake-2";
    await mgr.probe("codex");
    await until(() => mgr.upgradeChecks().codex?.state === "done");
    expect(mgr.upgradeChecks().codex).toMatchObject({ verdict: "inconclusive", attempt: 2 });
    expect(events.some((e) => e.notify)).toBe(false);
  });

  it("探测本身判定不兼容（缺必需能力）：不冒烟、不重试，直接通知", async () => {
    codex.binaryVersion = "fake-2";
    codex.probeState = "incompatible";
    await mgr.probe("codex");
    await until(() => mgr.upgradeChecks().codex?.state === "done");
    expect(smokeCalls).toBe(0);
    expect(mgr.upgradeChecks().codex).toMatchObject({ verdict: "incompatible", attempt: 1, probeState: "incompatible" });
    expect(events.filter((e) => e.notify)).toHaveLength(1);
  });

  it("待登录：没能完成，不冒烟、不推送", async () => {
    codex.binaryVersion = "fake-2";
    codex.probeState = "needs-login";
    await mgr.probe("codex");
    await until(() => mgr.upgradeChecks().codex?.state === "waiting-retry" || mgr.upgradeChecks().codex?.state === "done");
    expect(smokeCalls).toBe(0);
    await until(() => mgr.upgradeChecks().codex?.state === "done");
    expect(mgr.upgradeChecks().codex?.verdict).toBe("inconclusive");
    expect(events.some((e) => e.notify)).toBe(false);
  });

  it("手动自检：版本没变也跑；正在跑时再点返回同一轮；记录带 manual", async () => {
    const [a, b] = await Promise.all([mgr.runUpgradeCheck("codex"), mgr.runUpgradeCheck("codex")]);
    expect(a.id).toBe(b.id);
    expect(smokeCalls).toBe(1);
    expect(a).toMatchObject({ manual: true, verdict: "passed", state: "done" });
  });

  it("只对登记的 runtime 开放", async () => {
    await expect(mgr.runUpgradeCheck("claude-code")).rejects.toThrow(/暂不支持/);
  });

  it("记录只保留最近 20 条", async () => {
    for (let i = 0; i < 22; i++) await mgr.runUpgradeCheck("codex");
    expect(mgr.store.upgradeChecks()).toHaveLength(20);
  });
});
