import { describe, expect, it } from "vitest";
import { platformInjectionItem, platformInjections, chatModeInstructions, plainChatInstructions } from "../src/platform-injection.js";
import { quickReplyPrompt } from "../src/quick-replies.js";
import type { ProjectedEvent } from "../src/types.js";

const event = (patch: Partial<ProjectedEvent>): ProjectedEvent => ({
  key: "platform-memory:1", seq: 1, kind: "notice", text: "已载入平台公共记忆：9 条", source: "platform",
  parserVersion: "v1", availability: "recorded", recordedAt: "2026-10-31T12:00:00.000Z", ...patch
});
const BODY = "【平台公共记忆】\n全局：\n- 用中文沟通。";

describe("platformInjections", () => {
  it("把首轮注入事件还原成卡片条目：正文、常驻条数、按需条数、轮次", () => {
    const item = platformInjectionItem(event({ turnNo: 1, injection: { label: "平台公共记忆", text: BODY, count: 9, onDemand: 82 } }))!;
    expect(item).toMatchObject({
      key: "platform-memory:1", label: "平台公共记忆", notice: "已载入平台公共记忆：9 条",
      count: 9, onDemand: 82, turnNo: 1, at: "2026-10-31T12:00:00.000Z"
    });
    expect(item.text).toBe(BODY);
    expect(item.chars).toBe(Array.from(BODY).length);
  });

  it("没有正文的事件不出条目（改造前的老会话只有那句通知），其他事件不混进来", () => {
    const items = platformInjections([
      event({}),                                                                                   // 改造前的老通知：只有条数
      event({ key: "user:1", kind: "message", text: "你好" }),                                      // 用户消息
      event({ key: "platform-memory:2", injection: { label: "平台公共记忆", text: "  ", count: 1 } }), // 空正文
      event({ key: "platform-memory:3", seq: 3, injection: { label: "平台公共记忆", text: "- A", count: 0, onDemand: 7 }, occurredAt: "2026-10-31T12:05:00.000Z" })
    ]);
    expect(items.map((i) => i.key)).toEqual(["platform-memory:3"]);
    // 发生时间优先：卡片按它排序
    expect(items[0]!.at).toBe("2026-10-31T12:05:00.000Z");
    expect(items[0]!.count).toBe(0);
    expect(items[0]!.onDemand).toBe(7);
  });

  it("异常超长正文截断到上限，长度仍按原文报", () => {
    const huge = "字".repeat(20_010);
    const item = platformInjectionItem(event({ injection: { label: "平台公共记忆", text: huge, count: 1 } }))!;
    expect(Array.from(item.text)).toHaveLength(20_000);
    expect(item.chars).toBe(20_010);
  });

  it("侧栏公共记忆卡片只收 platform-memory:*，不把设计规范与平台技能的注入原文混进去", () => {
    const items = platformInjections([
      event({ key: "platform-memory:1", injection: { label: "平台公共记忆", text: BODY, count: 1 } }),
      event({ key: "platform-design:1", text: "已载入设计规范入口", injection: { label: "平台设计规范", text: "【平台设计规范】…", count: 1 } }),
      event({ key: "platform-skill:1", text: "已载入平台技能：界面打磨", injection: { label: "平台技能", text: "【平台技能：界面打磨】…", count: 1 } })
    ]);
    expect(items.map((i) => i.key)).toEqual(["platform-memory:1"]);
  });
});


describe("问答阶段操作授权与修改源码确认的边界", () => {
  it.each(["codex", "claude-code", "pi", "qoder-cn"])("%s 普通与出稿说明均明确授权流程，不把授权当成开始改", (kind) => {
    for (const draft of [false, true]) {
      const text = chatModeInstructions(kind, draft);
      expect(text).toContain("操作授权不等于修改源码");
      expect(text).toContain("邮件搜索、正文读取和附件下载直接走能力网关");
      expect(text).toContain("发起对应的授权流程");
      expect(text).toContain("不得为了获取授权而询问「要我开始改吗？」");
      expect(text).toContain("授权不能解除问答阶段的文件写入限制");
    }
  });
  it("推荐选项明确操作授权不能标成开始改", () => {
    expect(quickReplyPrompt("请授权读取服务", undefined, { chat: true })).toContain('不得为这类同意添加 "action":"upgrade"');
  });
  it("出稿能力回退后仍保留授权边界", () => {
    expect(plainChatInstructions(chatModeInstructions("codex", true))).toContain("操作授权不等于修改源码");
  });
});

describe("问答阶段被工具规则拒绝后的下一步提示", () => {
  it.each(["codex", "claude-code", "pi", "antigravity"])("%s 普通与出稿说明都要求别重试、改用允许工具或说明后询问", (kind) => {
    for (const draft of [false, true]) {
      const text = chatModeInstructions(kind, draft);
      expect(text).toContain("不要重试同一条命令或换写法绕过");
      expect(text).toContain("改用允许的工具");
      expect(text).toContain("是否进入修改阶段");
      expect(text).toContain("避免使用 node -e");
    }
  });
});
