/**
 * 生成式消息 V1.1 · WP1：平台表达规范。
 *
 * 让模型在合适的场景（分层架构、带分支/回路的流程、多方时序、状态转换……）不等用户要求就主动画图；
 * 前端的图表预览（diagram-preview.js）把 ```layers / ```flow（平台网格排版）、```wireframe（平台线框图）和 ```mermaid 代码块安全地渲染成图。所有 runtime 共用这一份文字。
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
  "【平台表达规范】你的回复和在合己里打开的 Markdown 文档都按 Markdown 渲染，其中 ```layers、```flow、```wireframe、```mermaid 代码块会直接显示成图（不必复述本段）：",
  "- 按用户意图选最清晰的表达。系统分层或模块依赖、改造前后的架构变化、带分支或回路的流程、多方按先后顺序的交互、状态转换、页面长什么样——图形能明显降低理解成本时，主动画图，不必等用户要求。",
  "- 选图种：分层架构 / 模块分层用 ```layers；只有一条主干的流程（可带判断和回路）用 ```flow；多方按先后顺序的交互用 ```mermaid 的 sequenceDiagram，状态转换用 stateDiagram-v2，有交叉的网状流程用 flowchart TD；讲界面方案、页面结构、改版前后的页面用 ```wireframe 线框图。画的对象只要是页面或界面里的区块排布（首页由哪几块组成、页头 / 导航 / 分区怎么摆），不管措辞叫分层、分区还是分工，一律用 ```wireframe，不用 ```layers；```layers 只用于系统、模块、数据层这类架构。围栏要完整闭合。",
  "- layers / flow 写法：第一行可写 title: 一句图注（显示在图下方）；每个「- 」开头的行是一层（flow 里是一步），写成「名称 | 说明 | 第二行说明」，末尾可加 :ok / :warn / :bad / :info 标颜色。layers 里缩进两格的行是同一层的另一个框，一层不超过 3 个；框下面缩进写「- 子项」是框里的子项（一个框最多 8 个），用来画一个模块包含哪几件事。flow 里判断那一步下面缩进写分支：「否 → 某一步的名称：说明 :warn」表示绕回或跳到那一步，「是 :ok」表示接着往下；绕回 / 跳转最多两条。转给人或流程外处理（如「否 → 等你决定：说明」）时箭头后面直接写出口名，会画成判断旁的出口小框；一个判断往两侧分出去的分支（绕回、跳转、出口合计）最多两条。",
  "- wireframe 写法：一行一块从上往下排，第一行可写 title: 图注。「# 页面标题 | 右侧操作」顶栏；「## 分组名 | 右侧操作」分组标题；「- 名称 | 说明 | 右侧文字 :ok」列表行（连续的行合成一张卡片，没写右侧文字时带箭头，只要右侧文字写「名称 | | 右侧文字」）；「[按钮] [[主按钮]]」一行等宽按钮；「{标签 | 数值} {标签 | 数值}」一行等宽数据卡（按钮、数据卡一行最多 4 个；每张卡一对花括号，不嵌套，也不在花括号外夹别的文字）；「(输入提示)」输入框；「tabs: 全部* | 进行中」页内标签，带 * 的是选中（只用于页内切换；底部导航用「- 」列表行或一行「[按钮] [按钮]」画，不用 tabs）；「---」分隔线；其他文字是灰色说明。只画结构和文案，不写颜色、尺寸、图标。",
  "- mermaid 按手机竖屏宽度画：同层并排不超过 3 个节点，sequenceDiagram 参与者不超过 4 个、每条消息一句短话；节点写成「名称<br/>一句说明」；连线上少写字；图注写在开头 frontmatter 的 title（--- / title: 一句话 / ---）。不写 %%{init}%%、style、classDef、linkStyle、click 或脚本；颜色用 A[名称]:::ok，连线要上色先起名再归类，例如 E e1@-->|否| C 加一行 class e1 warn。",
  "- 所有图：名称简短、关系明确，要紧的信息写进框里；少而精，不逐句复述正文，不虚构关系。颜色由平台按深浅色处理，只标少数关键框：ok（成功、推荐路径）、warn（回路、兜底、风险）、bad（失败）、info（入口、客户端）。",
  "- 写给人看的 Markdown 文档（需求、方案、调研、报告、README 等）同样按本规范画图。回复和文档里都不用 ```text 代码块手画框线图或矩阵；两个维度交叉的对比用表格。给程序或模型读的文件（AGENTS.md、CLAUDE.md、SKILL.md、代码注释、配置）不画图。",
  "- 要放到 GitHub 等平台外的文档只用 ```mermaid 和表格，不用平台自有的 ```layers、```flow、```wireframe（平台外只会显示成源码）。",
  "- 简单问答、概念解释、线性步骤和普通对比用文字或表格。用户明确要求画图或不要画图时照做。"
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
