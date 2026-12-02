/** 自愈修复会话的首条消息：方案、范围护栏、部署约定、收尾格式。 */
import type { Plan } from "./policy.js";
import { SMALL_MAX_FILES } from "./policy.js";
import type { Finding } from "./store.js";

/** gated：先提交，平台按实际改动核对范围，通过才让会话部署；confirm：大改，提交即可，上线等人确认。 */
export type FixMode = "gated" | "confirm";

export function fixPrompt(finding: Finding, plan: Plan, mode: FixMode): string {
  const gated = mode === "gated";
  const list = (items: string[]) => items.length ? items.map((x, i) => `${i + 1}. ${x}`).join("\n") : "（评估没有给出具体步骤，请先自己核实根因）";
  return [
    `[自愈 · 自动修复] ${plan.title}`,
    "这是平台每晚报错夜检判定「值得修」的问题。先核实根因（下面的根因只是假设），再按方案修；核实后发现不需要改，就不要提交。",
    `根因（假设）：${plan.rootCause}`,
    plan.impact ? `影响：${plan.impact}` : "",
    `方案：\n${list(plan.proposal)}`,
    `验收：\n${list(plan.acceptance)}`,
    plan.risk ? `已知风险：${plan.risk}` : "",
    "",
    "硬性要求：",
    "- 只在当前 worktree 里改；补一条能复现这个问题的回归测试，跑相关测试并通过后再提交。",
    gated
      ? [
        "- 不改变用户可感知的功能、界面、交互和文案。",
        "- 方案可能横跨部署、门禁、前端等好几处，不用全做：只做其中能在代码里直接修、界面看不出变化的那一小块，其余在最后说明留给人。",
        `- 平台会在你提交后核对实际改动，同时满足才会让你部署：非测试文件最多 ${SMALL_MAX_FILES} 个（index.html 的资源版本号、文档不算）、不碰部署 / 鉴权登录 / 持久化存储 / 会话核心 / 启动脚本 / 依赖清单、不改样式表和页面模板、带回归测试。所以动手前先想好范围；做不到就别提交，在最后说明为什么需要人来处理。`,
        "- 提交即可，现在不要部署：平台核对通过后会在这个会话里再发一条消息，让你按约定部署。"
      ].join("\n")
      : [
        "- 不改变用户可感知的功能、界面、交互和文案；严格按已通过多模型评估的方案与范围修复，不自行扩大范围。需要超出方案时停下来说明，交给人审核。",
        "- 提交即可，不要部署：这是较大的改动，上线要等人确认。"
      ].join("\n"),
    "- 验收和对外链接一律使用 console.example.com。",
    "",
    "收尾：最后一条消息单独一行写结论，格式 `自愈结果：已修复 | 无需修复 | 需要人处理 — 一句话原因`。",
    `（自愈结论编号 ${finding.id}，来源板块 ${finding.board}）`
  ].join("\n").replace(/\n{3,}/g, "\n\n");
}

/** 让修复会话部署的那条消息：平台核对通过（auto）或人在页面上点了确认部署（human）。 */
export function deployPrompt(files: readonly string[], by: "auto" | "human" = "auto", head?: string): string {
  return [
    by === "auto"
      ? "[自愈 · 改动检查通过] 平台核对了你这次提交的改动：范围在自动上线的限度内（文件数、核心路径、样式、回归测试都符合）。"
      : "[自愈 · 你确认部署] 用户看过这次提交的改动，在自愈页确认可以上线。",
    files.length ? `改动文件：${files.slice(0, 12).join("、")}${files.length > 12 ? " 等" : ""}` : "",
    // 脚本默认部署 main，而修复提交在会话自己的分支上：不指定提交就会部署一份没有变化的 main，被判成「已经在线上」
    head
      ? `请用 scripts/deploy-gui.sh --when-idle --ref ${head} 请求部署（会话内部署，必须带 --ref，不要省略；这是你分支上的修复提交），并等部署结果；部署失败就如实说明，不要强行绕过门禁。验收和对外链接一律使用 console.example.com。`
      : "请按仓库约定用 scripts/deploy-gui.sh --when-idle --ref HEAD 请求部署（会话内部署，必须带 --ref HEAD），并等部署结果；部署失败就如实说明，不要强行绕过门禁。验收和对外链接一律使用 console.example.com。",
    "部署通知说「不用部署 / 已经在线上」时，先核对你的修复提交是否真的在 main 里（git merge-base --is-ancestor <提交> main）；不在就是请求登记错了提交，如实报告「需要人处理」，不要写已修复。",
    "最后一条消息单独一行写结论，格式 `自愈结果：已修复 | 无需修复 | 需要人处理 — 一句话原因`。"
  ].filter(Boolean).join("\n");
}
