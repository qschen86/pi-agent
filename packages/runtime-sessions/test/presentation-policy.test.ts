import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PRESENTATION_POLICY } from "../src/presentation-policy.js";

describe("平台表达规范：页面区块排布用 wireframe", () => {
  it("规范明确页面 / 界面区块排布一律 wireframe，layers 只给架构", () => {
    expect(PRESENTATION_POLICY).toContain("一律用 ```wireframe，不用 ```layers");
    expect(PRESENTATION_POLICY).toContain("```layers 只用于系统、模块、数据层这类架构");
  });

  it("规范写明数据卡不嵌套、底部导航不用 tabs", () => {
    expect(PRESENTATION_POLICY).toContain("每张卡一对花括号，不嵌套");
    expect(PRESENTATION_POLICY).toContain("底部导航用「- 」列表行或一行「[按钮] [按钮]」画，不用 tabs");
  });

  it("界面打磨技能的汇报要求附 wireframe 页面结构图", () => {
    const skill = readFileSync(new URL("../../../skills/platform/ui-design-refinement/SKILL.md", import.meta.url), "utf8");
    expect(skill).toContain("```wireframe");
    expect(skill).toContain("页面结构缩略图");
  });
});
