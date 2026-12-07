import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PI_COMPACTION_DEFAULTS, PI_DEEPSEEK_COMPACTION, preparePiRuntime, resolvePiCompactionPolicy } from "../src/pi-runtime-env.js";

const made: string[] = [];
const dir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

function source(settings?: unknown): string {
  const d = dir("pi-compact-src-");
  if (settings) writeFileSync(join(d, "settings.json"), JSON.stringify(settings));
  return d;
}
function written(root: string): Record<string, any> | undefined {
  const file = join(root, "pi-agent", "settings.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
}

describe("DeepSeek 会话的上下文压缩默认值", () => {
  it("开启后给两个 DeepSeek 模型写入触发线和保留量，触发线约 15 万", () => {
    const rt = preparePiRuntime(dir("pi-compact-rt-"), { sourceAgentDir: source(), provider: "deepseek", compactionDefaults: true });
    const overrides = written(rt.root)!.compaction.modelOverrides;
    expect(overrides["deepseek/deepseek-flash"]).toEqual(PI_DEEPSEEK_COMPACTION);
    expect(overrides["deepseek/deepseek-v4-pro"]).toEqual(PI_DEEPSEEK_COMPACTION);
    // 原生窗口 100 万：触发线 = 窗口 − reserveTokens
    expect(1_000_000 - PI_DEEPSEEK_COMPACTION.reserveTokens).toBe(150_000);
    expect(PI_DEEPSEEK_COMPACTION.keepRecentTokens).toBe(40_000);
    expect(rt.carried.settingsKeys).toContain("compaction");
  });

  it("本轮指定的模型也会覆盖到", () => {
    const rt = preparePiRuntime(dir("pi-compact-rt-"), { sourceAgentDir: source(), provider: "deepseek", model: "deepseek-next", compactionDefaults: true });
    expect(written(rt.root)!.compaction.modelOverrides["deepseek/deepseek-next"]).toEqual(PI_DEEPSEEK_COMPACTION);
  });

  it("用户 settings.json 里写了同名项就以用户的为准，其余设置原样保留", () => {
    const rt = preparePiRuntime(dir("pi-compact-rt-"), {
      sourceAgentDir: source({
        theme: "dark", defaultProvider: "deepseek",
        compaction: { enabled: true, modelOverrides: { "deepseek/deepseek-flash": { reserveTokens: 700_000 }, "other/model": { keepRecentTokens: 1 } } }
      }),
      compactionDefaults: true
    });
    const s = written(rt.root)!;
    expect(s.theme).toBe("dark");
    expect(s.compaction.enabled).toBe(true);
    expect(s.compaction.modelOverrides["deepseek/deepseek-flash"]).toEqual({ reserveTokens: 700_000, keepRecentTokens: 40_000 });
    expect(s.compaction.modelOverrides["other/model"]).toEqual({ keepRecentTokens: 1 });
  });

  it("不开 compactionDefaults（如评测装配）不写任何压缩设置", () => {
    const rt = preparePiRuntime(dir("pi-compact-rt-"), { sourceAgentDir: source(), provider: "deepseek" });
    expect(written(rt.root)).toBeUndefined();
  });

  it("非 DeepSeek provider 不受影响", () => {
    const rt = preparePiRuntime(dir("pi-compact-rt-"), { sourceAgentDir: source(), provider: "openai", compactionDefaults: true });
    expect(written(rt.root)).toBeUndefined();
  });

  it("没传 provider 时按用户 defaultProvider 判断", () => {
    const rt = preparePiRuntime(dir("pi-compact-rt-"), { sourceAgentDir: source({ defaultProvider: "deepseek" }), compactionDefaults: true });
    expect(written(rt.root)!.compaction.modelOverrides["deepseek/deepseek-flash"]).toEqual(PI_DEEPSEEK_COMPACTION);
  });
});

describe("压缩策略解析（界面卡用）", () => {
  it("没有设置也没有平台默认值时按 Pi 默认值回答", () => {
    expect(resolvePiCompactionPolicy({ provider: "openai", model: "gpt-5" })).toEqual({ ...PI_COMPACTION_DEFAULTS, source: "pi-default" });
  });
  it("DeepSeek 走平台叠加的默认值，与写进沙箱的 settings 同源", () => {
    expect(resolvePiCompactionPolicy({ provider: "deepseek", model: "deepseek-flash" })).toEqual({
      enabled: true, reserveTokens: PI_DEEPSEEK_COMPACTION.reserveTokens, keepRecentTokens: PI_DEEPSEEK_COMPACTION.keepRecentTokens, source: "platform-default"
    });
    // 其它 DeepSeek 模型也吃到同一份默认值（platform 只按 provider 叠）
    expect(resolvePiCompactionPolicy({ provider: "deepseek", model: "deepseek-next" }).reserveTokens).toBe(PI_DEEPSEEK_COMPACTION.reserveTokens);
  });
  it("用户设置优先于平台默认值，模型级优先于全局", () => {
    const compaction = { reserveTokens: 200_000, modelOverrides: { "deepseek/deepseek-flash": { reserveTokens: 700_000, keepRecentTokens: 10_000 } } };
    expect(resolvePiCompactionPolicy({ compaction, provider: "deepseek", model: "deepseek-flash" })).toEqual({
      enabled: true, reserveTokens: 700_000, keepRecentTokens: 10_000, source: "settings"
    });
    expect(resolvePiCompactionPolicy({ compaction, provider: "deepseek", model: "deepseek-v4-pro" })).toEqual({
      enabled: true, reserveTokens: 200_000, keepRecentTokens: PI_DEEPSEEK_COMPACTION.keepRecentTokens, source: "settings"
    });
  });
  it("评测装配不叠平台默认值；非法数值当作没写", () => {
    expect(resolvePiCompactionPolicy({ provider: "deepseek", model: "deepseek-flash", platformDefaults: false })).toMatchObject({ reserveTokens: PI_COMPACTION_DEFAULTS.reserveTokens, source: "pi-default" });
    expect(resolvePiCompactionPolicy({ compaction: { reserveTokens: -5, enabled: "yes" }, provider: "openai" })).toMatchObject({ enabled: true, reserveTokens: PI_COMPACTION_DEFAULTS.reserveTokens });
  });
});
