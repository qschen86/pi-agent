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

  it("Markdown 文档也按规范画图，不手画 ASCII 框线；放 GitHub 的只用 mermaid", () => {
    expect(PRESENTATION_POLICY).not.toContain("不影响写进文件的内容");
    expect(PRESENTATION_POLICY).toContain("写给人看的 Markdown 文档（需求、方案、调研、报告、README 等）同样按本规范画图");
    expect(PRESENTATION_POLICY).toContain("不用 ```text 代码块手画框线图或矩阵");
    expect(PRESENTATION_POLICY).toContain("给程序或模型读的文件（AGENTS.md、CLAUDE.md、SKILL.md、代码注释、配置）不画图");
    expect(PRESENTATION_POLICY).toContain("要放到 GitHub 等平台外的文档只用 ```mermaid 和表格，不用平台自有的 ```layers、```flow、```wireframe");
  });

  it("flow 写法教模型把转人工写成流程外出口", () => {
    expect(PRESENTATION_POLICY).toContain("箭头后面直接写出口名，会画成判断旁的出口小框");
  });

  it("规范正文里的三个反引号不放行首", () => {
    for (const line of PRESENTATION_POLICY.split("\n")) expect(line.startsWith("```")).toBe(false);
  });

  it("界面打磨技能的汇报要求附 wireframe 页面结构图", () => {
    const skill = readFileSync(new URL("../../../skills/platform/ui-design-refinement/SKILL.md", import.meta.url), "utf8");
    expect(skill).toContain("```wireframe");
    expect(skill).toContain("页面结构缩略图");
  });
});
