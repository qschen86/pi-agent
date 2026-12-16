import { describe, expect, it } from "vitest";
import { SCREENSHOT_INSTRUCTIONS, SCREENSHOT_INSTRUCTIONS_EN } from "../../pi-runtime/src/screenshot-policy.mjs";
import { LOCALE_INSTRUCTIONS_EN } from "../src/locale-instructions.js";
import { runtimeRecordInstructions } from "../src/platform-injection.js";
import { platformPrompts, PRESENTATION_POLICY_EN, runtimeRecordInstructionsEn } from "../src/platform-prompts-en.js";
import { prependPlatformPreamble, userVisiblePrompt } from "../src/platform-skills.js";

const CJK = /[㐀-鿿]/;
const access = { contextFile: "/tmp/ctx/context.json", clientPath: "/opt/heji/runtime-record.mjs" };

describe("平台提示块英文版（多语言 v4.36）", () => {
  it("英文会话拿英文版，中文和未记语言的会话拿中文版", () => {
    expect(platformPrompts("en").browserAcceptance).toBe(SCREENSHOT_INSTRUCTIONS_EN);
    expect(platformPrompts("zh-CN").browserAcceptance).toBe(SCREENSHOT_INSTRUCTIONS);
    expect(platformPrompts(undefined).record(access)).toBe(runtimeRecordInstructions(access));
  });

  it("英文版每一块都不夹中文，记录入口只带路径", () => {
    const en = platformPrompts("en");
    for (const text of [en.browserAcceptance, en.linkRead, en.processCleanup, en.presentation, en.runtimeRulesHeader, en.record(access), LOCALE_INSTRUCTIONS_EN]) {
      expect(text).not.toMatch(CJK);
    }
    expect(runtimeRecordInstructionsEn(access)).toContain(JSON.stringify(access.clientPath));
    expect(runtimeRecordInstructionsEn(access)).toContain(JSON.stringify(access.contextFile));
  });

  it("英文表达规范保留关键约束，三个反引号不放行首", () => {
    expect(PRESENTATION_POLICY_EN).toContain("always use ```wireframe, not ```layers");
    expect(PRESENTATION_POLICY_EN).toContain("not tabs");
    expect(PRESENTATION_POLICY_EN).toContain("use only ```mermaid and tables");
    for (const line of PRESENTATION_POLICY_EN.split("\n")) expect(line.startsWith("```")).toBe(false);
  });

  it("英文平台块走前言时展示层能切出用户原文", () => {
    const prompt = prependPlatformPreamble(LOCALE_INSTRUCTIONS_EN, prependPlatformPreamble(PRESENTATION_POLICY_EN, "hello"));
    expect(userVisiblePrompt(prompt)).toBe("hello");
  });
});
