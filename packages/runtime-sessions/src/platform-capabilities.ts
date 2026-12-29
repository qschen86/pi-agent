import { CAPABILITIES, RUNTIME_KINDS, type CapabilityName, type RuntimeKind, type RuntimeProfile } from "./types.js";

/** 平台对可执行驱动的接入约定。历史记录仍用 RuntimeKind 解码。 */
export type ActiveRuntime = Exclude<RuntimeKind, "claude-code">;
export const ACTIVE_RUNTIMES = RUNTIME_KINDS.filter((kind): kind is ActiveRuntime => kind !== "claude-code");

interface Integration {
  transport: RuntimeProfile["transport"];
  steer: boolean;
  fast?: boolean;
  modelSelection?: boolean;
  chatDraft: boolean;
  autoSmoke: boolean;
  continuation: boolean;
  unavailable: readonly CapabilityName[];
}

export const INTEGRATIONS: Record<ActiveRuntime, Integration> = {
  codex: { transport: "app-server-stdio", steer: true, fast: true, modelSelection: true, chatDraft: true, autoSmoke: true, continuation: false, unavailable: [] },
  pi: { transport: "pi-rpc", steer: true, chatDraft: true, autoSmoke: false, continuation: false, unavailable: ["rateLimits"] },
  antigravity: { transport: "acp-stdio", steer: false, chatDraft: true, autoSmoke: false, continuation: true, unavailable: [] },
  qodercn: { transport: "acp-stdio", steer: false, chatDraft: false, autoSmoke: false, continuation: false, unavailable: ["roleInstructions"] }
};

const native: Record<CapabilityName, string> = {
  create: "创建会话", read: "历史读取", stream: "流式消息", resume: "续聊", interrupt: "中断",
  approval: "原生审批", usage: "用量", rateLimits: "账号额度", roleInstructions: "系统指令追加", imageInput: "图片输入"
};

type Support = "探测" | "宿主" | "适配" | "降级" | "不支持" | "未启用";
interface Entry {
  id: string;
  name: string;
  owner: string;
  rule: string;
  support: Support | ((integration: Integration) => Support);
}
const injection = (i: Integration) => i.unavailable.includes("roleInstructions") ? "降级" : "适配";

/** “探测”只表示驱动有检测通道。版本、登录态与实际可用性仍以 RuntimeProfile 为准。 */
const entries: Entry[] = [
  ...CAPABILITIES.map((id): Entry => ({
    id, name: native[id], owner: "driver.probe", rule: "按版本读取 capabilities 的状态和原因，未知不能视作支持",
    support: i => i.unavailable.includes(id) ? "不支持" : "探测"
  })),
  { id: "identity", name: "身份与登录恢复", owner: "manager", support: "适配", rule: "按身份隔离，认证失败后重新核验" },
  { id: "selection", name: "运行时选择与停用", owner: "manager", support: "宿主", rule: "创建前核对启用状态、模型、档案版本和身份" },
  { id: "modelSelection", name: "模型与推理强度选择", owner: "codex-decision + codex-selection + manager", support: i => i.modelSelection ? "宿主" : "不支持", rule: "首条消息提交和确认开工时各调用至多一次 Decision 2，默认仅推荐。开启自动后可为本次规划手选，仅自动采纳时在用户消息前显示决策来源、模型和推理强度。开工后固定模型和推理强度" },
  { id: "fast", name: "生成速度", owner: "driver + manager", support: i => i.fast ? "探测" : "不支持", rule: "默认标准，按账号和模型探测加速，按会话保存，派发前复核工作区策略" },
  { id: "roles", name: "角色会话", owner: "manager", support: i => i.unavailable.includes("roleInstructions") ? "不支持" : "探测", rule: "要求系统指令通道，不允许退回普通消息" },
  { id: "evaluation", name: "评测隔离", owner: "evaluation", support: "宿主", rule: "输入与报告目录分离，策略签名和执行通道另行核验" },
  { id: "privacy", name: "隐私保护", owner: "manager", support: "宿主", rule: "开启时按回合记录保护范围，完整代理另需 Pi 供应商支持" },
  { id: "capacity", name: "并发与执行预算", owner: "shared-slots + execution-budget", support: "宿主", rule: "按可用名额调度，进程消失与原生终态分开核验" },
  { id: "turns", name: "可见轮次、胶囊与目录", owner: "turn-presentation", support: "宿主", rule: "自动补齐并入原轮，开始改连续编号，手动部署单列" },
  { id: "origin", name: "消息来源", owner: "message-origin", support: "宿主", rule: "按生产者区分用户与自动消息，保留执行号" },
  { id: "outbox", name: "排队与定时发送", owner: "manager", support: "宿主", rule: "未送达消息保留，按会话出队" },
  { id: "steer", name: "运行中插话", owner: "driver", support: i => i.steer ? "适配" : "降级", rule: "需送达回执，不支持时保留排队" },
  { id: "upgrade", name: "问答转修改", owner: "manager", support: "宿主", rule: "确认后新建可写会话，不继承问答授权" },
  { id: "chatDraft", name: "问答出稿", owner: "chat-draft", support: i => i.chatDraft ? "适配" : "不支持", rule: "仅开放草稿区，能力不可用时回退只读" },
  { id: "worktree", name: "独立工作区", owner: "worktree", support: "宿主", rule: "核对仓库、路径、分支和会话归属" },
  { id: "access", name: "自动授权与边界", owner: "access-policy", support: "宿主", rule: "只放行明确允许的操作，保留阶段及原生限制" },
  { id: "grant", name: "操作审批", owner: "manager", support: "宿主", rule: "本次或整会话，复用留痕，可撤销，隔离其他会话" },
  { id: "question", name: "真人提问", owner: "manager", support: "宿主", rule: "会话授权不能代答，过期与撤回后拒绝迟到决定" },
  { id: "memory", name: "公共记忆注入", owner: "manager", support: "宿主", rule: "按场景加载前言，压缩后按需重注入" },
  { id: "skills", name: "平台技能与设计合同", owner: "platform-skills", support: "宿主", rule: "按目标和技能开关加载前言" },
  { id: "instructions", name: "平台操作指引", owner: "platform-injection", support: injection, rule: "无系统指令时将验收、卡片等规则放入首轮前言" },
  { id: "record", name: "记录入口", owner: "manager", support: i => i.unavailable.includes("roleInstructions") ? "不支持" : "适配", rule: "依赖系统指令和宿主授权上下文" },
  { id: "browser", name: "平台浏览器", owner: "platform-browser", support: "适配", rule: "已挂载的平台操作免确认，外部操作按策略判断" },
  { id: "ui", name: "交互卡片", owner: "a2ui", support: "适配", rule: "经 platform_ui 校验目录和事务" },
  { id: "gateway", name: "外部能力网关", owner: "capability-access", support: "适配", rule: "已挂载网关的搜索、说明和调用入口免工具确认，按连接、阶段和活动回合限定范围，只读免批，写入和发送由网关鉴权" },
  { id: "localData", name: "本地应用数据", owner: "capability-access", support: "宿主", rule: "开放集合查询免批，写入按业务授权，可撤销" },
  { id: "rooms", name: "群聊与对比", owner: "manager", support: "宿主", rule: "成员和通道隔离，角色注入依赖探测" },
  { id: "attachments", name: "附件与历史图片", owner: "attachments", support: "宿主", rule: "当前会话可读，明确要求时可搜索本人历史附件并临时读取，持久关联需授权，图片发送另查输入能力" },
  { id: "handoff", name: "上下文接续与额度恢复", owner: "manager", support: "宿主", rule: "按来源接续，额度与授权另行判定" },
  { id: "terminal", name: "终态与迟到事件", owner: "manager + driver", support: "适配", rule: "区分主动停止、意外中断、未知及失败，工具结果独立于轮次终态" },
  { id: "continuation", name: "原生后台续写同步", owner: "antigravity-continuation", support: i => i.continuation ? "适配" : "未启用", rule: "仅同步可归属的 Antigravity 后台任务，未知来源保留冲突" },
  { id: "cache", name: "缓存与上下文观测", owner: "cache-monitor", support: "宿主", rule: "基于可取得的用量与上下文统计，缺测不能当成零消耗" },
  { id: "phase", name: "阶段计划与纠偏", owner: "phase-plan", support: "宿主", rule: "从确认范围跟踪交付，约束下一步建议" },
  { id: "boundary", name: "工作区边界与外部写入", owner: "boundary-watch + manager", support: "宿主", rule: "按可用的快照和指纹判断改动归属，冲突阻止续跑" },
  { id: "gates", name: "回合检查与补齐", owner: "turn-gates", support: "宿主", rule: "按交付物、设计和工作区边界检查，补齐沿用原轮" },
  { id: "digest", name: "摘要与推荐操作", owner: "turn-assist", support: "宿主", rule: "辅助调用独立计量，不作为部署授权" },
  { id: "autoDeploy", name: "自动部署", owner: "deploy-turn + deploy-queue + deploy-auto-resolve", support: "宿主", rule: "核实开关、基线、源码变化和归属，预检可修复时交回原会话，最多三次，重复回调只登记一次" },
  { id: "deployResult", name: "部署结果与接续", owner: "deploy-follow-up", support: "宿主", rule: "按发起会话和请求回传，通知与用户接续分开计数" },
  { id: "autoSmoke", name: "版本升级真实自检", owner: "upgrade-check", support: i => i.autoSmoke ? "宿主" : "未启用", rule: "默认名单，显式配置另计，仅覆盖流式、工具审批、中断和续聊" }
];

export const PLATFORM_CAPABILITIES = entries.map(({ support, ...entry }) => ({
  ...entry,
  runtimes: Object.fromEntries(ACTIVE_RUNTIMES.map(kind => [
    kind, typeof support === "function" ? support(INTEGRATIONS[kind]) : support
  ])) as Record<ActiveRuntime, Support>
}));
