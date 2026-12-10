/**
 * 生成式消息 V1.1 · WP1：平台表达规范。
 *
 * 让模型在合适的场景（分层架构、带分支/回路的流程、多方时序、状态转换……）不等用户要求就主动画 Mermaid 图；
 * 前端已有的图表预览（diagram-preview.js）负责把 ```mermaid 代码块安全地渲染成图。所有 runtime 共用这一份文字。
 *
 * 注入规则（见 docs/subsystems/runtime-sessions.md「平台表达规范」）：
 * - 只给人用的普通会话（含群聊可写成员）；项目 / 角色 / 评估会话、群聊只读成员不给。
 * - 会话首轮决定这个会话用不用：设置里该 runtime 没关就在会话记录上打标记；没有标记的会话（上线前的老会话、
 *   首轮时开关是关的）以后也不追补，避免老会话的提示缓存前缀突然变化。
 * - 支持系统提示追加的 runtime 走 roleInstructions，每轮都带：属于系统指令，不会被上下文压缩丢掉；
 *   不支持的（QoderCN）退回首轮前言，压缩后可能丢失——已知限制。
 * - 设置里关掉后，已打标记的会话下一轮起也不再带（不删历史、不影响图表预览本身）。
 */

/** 文字里的 ``` 不要放在行首：走首轮前言时它会显示在平台卡片里，行首的三个反引号会被当成代码块开头 */
export const PRESENTATION_POLICY = [
  "【平台表达规范】你的回复会在合己聊天界面按 Markdown 渲染，其中 ```mermaid 代码块会直接显示成图（不必复述本段）：",
  "- 按用户意图选最清晰的表达。系统分层或模块依赖、改造前后的架构变化、带分支或回路的流程、多方按先后顺序的交互、状态转换——图形能明显降低理解成本时，主动画 Mermaid 图，不必等用户要求。",
  "- 用完整闭合的 ```mermaid 围栏。架构和流程用 flowchart TD（分层用 subgraph），多方交互用 sequenceDiagram，状态转换用 stateDiagram-v2。",
  "- 节点名简短、关系明确，适合手机竖屏阅读；少而精，不逐句复述正文，不虚构关系，不写 %%{init}%%、样式、click 或脚本。",
  "- 简单问答、概念解释、线性步骤和普通对比用文字或表格。用户明确要求画图或不要画图时照做。只针对给用户看的回复，不影响写进文件的内容。"
].join("\n");

export interface PresentationPolicyInput {
  /** 这个会话是否接收平台提示（普通会话 / 群聊可写成员） */
  platformPromptOn: boolean;
  turnNo: number;
  /** 会话首轮已决定启用（会话记录上的标记） */
  marked: boolean;
  /** 设置里该 runtime 关掉了主动画图 */
  off: boolean;
  /** runtime 支持系统提示追加（roleInstructions） */
  roleInstructionsSupported: boolean;
}

export interface PresentationPolicyPlan {
  /** 首轮：在会话记录上打标记 */
  mark: boolean;
  /** 规范放在哪：系统提示追加 / 首轮前言 / 不注入 */
  channel: "role-instructions" | "preamble" | null;
}

export function planPresentationPolicy(input: PresentationPolicyInput): PresentationPolicyPlan {
  if (!input.platformPromptOn || input.off) return { mark: false, channel: null };
  const first = input.turnNo === 1;
  if (!first && !input.marked) return { mark: false, channel: null };
  if (input.roleInstructionsSupported) return { mark: first && !input.marked, channel: "role-instructions" };
  return { mark: first && !input.marked, channel: first ? "preamble" : null };
}
