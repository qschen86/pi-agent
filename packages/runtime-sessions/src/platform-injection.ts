/**
 * 平台首轮注入（公共记忆）的只读视图。
 *
 * 派发时平台把 `【平台公共记忆】…` 补在提示词最前面，同时在会话里留一条通知事件，
 * 事件上的 `injection` 字段带着那份正文。会话侧栏的「记忆」卡片取这里的数据，
 * 点开就能看到当时实际注入了什么（正文随规则增删会变，事后无法从数据文件还原）。
 */
import { ruleTitleOf } from "./memory-enforcement.js";
import type { PlatformEnforcement, ProjectedEvent } from "./types.js";

export interface PlatformInjectionItem {
  key: string;
  /** 注入块名字：平台公共记忆 */
  label: string;
  /** 会话里那条通知的原话，与时间线保持一致 */
  notice: string;
  /** 实际补进提示词的正文 */
  text: string;
  /** 常驻注入的条数 */
  count: number;
  /** 只给指针、按需查阅的条数 */
  onDemand?: number;
  /** 正文长度（按字符算，和中文计字一致） */
  chars: number;
  /** 这次注入时登记到会话的强约束检测规则（每轮结束后平台据此检查） */
  rules?: Array<{ topicId: string; ruleId: string; topic: string; statement: string; title: string }>;
  turnNo?: number;
  at: string;
}

/** 强约束记忆的一次回合结束校验：卡片里一条记录，点开看每条规则的结果与怎么改。 */
export interface PlatformCheckItem extends PlatformEnforcement {
  key: string;
  /** 会话里那条通知的原话，与时间线保持一致 */
  notice: string;
  turnNo?: number;
  at: string;
}

/** 单条注入正文的上限：公共记忆本身只有 INJECT_MAX_CHARS 级别的正文，这里只是兜底，防止异常数据把接口撑大 */
const MAX_TEXT = 20_000;

export function platformInjectionItem(e: ProjectedEvent): PlatformInjectionItem | undefined {
  const injection = e.injection;
  if (!injection || typeof injection.text !== "string" || !injection.text.trim()) return undefined;
  const chars = Array.from(injection.text);
  return {
    key: e.key,
    label: injection.label,
    notice: e.text ?? injection.label,
    text: chars.length > MAX_TEXT ? chars.slice(0, MAX_TEXT).join("") : injection.text,
    count: injection.count,
    ...(injection.onDemand !== undefined ? { onDemand: injection.onDemand } : {}),
    chars: chars.length,
    ...(injection.rules?.length ? { rules: injection.rules.map((r) => ({ topicId: r.topicId, ruleId: r.ruleId, topic: r.topic, statement: r.statement, title: ruleTitleOf(r) })) } : {}),
    ...(e.turnNo !== undefined ? { turnNo: e.turnNo } : {}),
    at: e.occurredAt ?? e.recordedAt
  };
}

export function platformInjections(events: readonly ProjectedEvent[]): PlatformInjectionItem[] {
  const out: PlatformInjectionItem[] = [];
  for (const e of events) {
    if (!e.key.startsWith("platform-memory:")) continue;
    const item = platformInjectionItem(e);
    if (item) out.push(item);
  }
  return out;
}

export function platformChecks(events: readonly ProjectedEvent[]): PlatformCheckItem[] {
  const out: PlatformCheckItem[] = [];
  for (const e of events) {
    if (!e.enforcement) continue;
    out.push({ ...e.enforcement, key: e.key, notice: e.text ?? "", ...(e.turnNo !== undefined ? { turnNo: e.turnNo } : {}), at: e.occurredAt ?? e.recordedAt });
  }
  return out;
}

/** Only paths, never credentials, travel through native developer instructions. */
export function runtimeRecordInstructions(access:{contextFile:string;clientPath:string}):string{
 return `平台记录入口：新建笔记/待办/日程调用 node ${JSON.stringify(access.clientPath)} --context ${JSON.stringify(access.contextFile)}（stdin 传 JSON，首次使用先跑 --help 看字段）；text 只写事项本身，不带「记录一下」「提醒我」这类交代和提醒词；提醒提前量与时间分别用 schedule 与正文里的提前量表达。周期日程缺起算日先问一句，问不到按 --help 用 schedulePending 勿降级为待办；禁止读取/改写上下文凭据，禁止按正文猜来源。`;
}
/** 问答阶段新建笔记/待办/日程走本地业务网关（独立业务写入授权，不调用会被问答规则拦截的 runtime-record.mjs）。 */
export const RUNTIME_RECORD_GATEWAY_INSTRUCTIONS = `平台记录入口：新建笔记/待办/日程通过能力网关（capability_search → capability_describe → capability_invoke）调用 local.notes.entries 或 local.calendar.events（发起独立业务写入授权，不要运行 runtime-record.mjs）；text 只写事项本身，不带「记录一下」「提醒我」这类交代和提醒词；提醒提前量与时间分别用 schedule 与正文里的提前量表达。周期日程缺起算日先问一句，问不到用 schedulePending 勿降级为待办；禁止按正文猜来源。`;

/** 注入给所有非只读/非评测会话的进程清理规范，避免 macOS/BSD pkill 误杀代理与后台服务。 */
export const PROCESS_CLEANUP_INSTRUCTIONS = `进程清理规范：停止临时预览或测试进程时，优先按启动时记录的 PID 或精确监听端口（如 lsof -tiTCP:<port> -sTCP:LISTEN）停止，不要宽泛按路径或用户名批量杀进程。macOS/BSD 下的 pkill/pgrep 选项必须写在匹配词之前，严禁写成 pkill -f <pattern> -u $USER 这类把选项放在匹配词之后的命令（后面的 -u、$USER 会被当成 OR 匹配词，误杀本机代理、隧道和后台服务）。`;

/** 问答会话里 AI 提交「执行计划」（Claude ExitPlanMode）时平台自动拒绝，回给 AI 的说明 */
export const CHAT_PLAN_EXIT_DENIED = "这是问答阶段，平台不批准「执行计划」，也不能在这里改文件。需要改文件时，先在回复里说清楚要做什么，并在末尾问用户「要我开始改吗？」。只有用户点了「开始改」或回复同意开始改后平台才会换成能改文件的状态；在那之前不要再尝试改文件，也不要对用户说「平台会交接 / 自动切换」。";
/**
 * 问答阶段「同意后怎么换」的共同说明（2026-12-16）：只有用户点了「开始改」或回复被平台认作同意才会换；
 * 还在问答阶段就说明没换成，AI 不要尝试改文件、不要说「平台会交接」，末尾再问一次。
 */
const CHAT_REJECTED_NEXT_STEP = "工具被平台问答规则拒绝（CHAT_DRAFT_ONLY）时，不要重试同一条命令或换写法绕过：改用允许的工具，或直接向用户说明受阻步骤和原因；需要改代码时再问用户是否进入修改阶段。";
const CHAT_MODE_CONSENT_RULES = "只有用户点了「开始改」或回复同意开始改，平台才会换成能改文件的状态并把这段对话交过去；你还能看到这段问答阶段说明，就说明还没换过去——这时即使用户说了「改吧」「继续按方案改」，也不要尝试修改文件，不要说「平台会交接 / 会自动切换」，简短确认要做的事，并在回复末尾再问一句「要我开始改吗？」。不要解释这个过程，也不要提「会话切换」「升级」之类的词。";
/** 操作授权与写代码确认分开；两种问答提示及出稿降级共用。 */
const CHAT_OPERATION_AUTHORIZATION_RULES = "操作授权不等于修改源码：在已连接账号和当前会话的访问范围内，外部只读能力默认免审批（邮件搜索、正文读取和附件下载直接走能力网关，其他已连接服务的只读查询如日历、GitHub、Cloudflare、阿里云、Bing 也直接走能力网关）；本地业务数据写入（如新建笔记/待办/日程、报告导入）仍需本地应用写入授权；不要运行 gwscli、runtime-record.mjs 或 shell 绕过网关。只读排查命令可直接使用（如 ls、cat、rg、git 只读子命令、ps、lsof、env/printenv、sqlite3 -readonly 的 SELECT/PRAGMA 查询、curl 只读 GET/HEAD 访问本机 127.0.0.1/localhost/[::1] 地址）。读取和分析 JSON / 日志优先使用文件读取工具、jq、rg 或 python3 -I -S -B -c 只读脚本，避免使用 node -e、未隔离的 python3 -c 或 $(...) 命令替换（会被问答规则拦截）。被拒绝后明确说明哪一步未执行及拒绝原因，不得只留进度或声称成功；能力网关的失败结果会同步到会话流，若工具调用超时但平台后来补了执行结果，以平台结果为准，不要猜测成功或把服务授权失效误报成权限范围问题。仅需账号连接、访问权限或工具操作授权时，应直接发起对应的授权流程；已有授权或平台免确认规则适用时直接继续，不得为了获取授权而询问「要我开始改吗？」。只有任务确实需要修改源码或写入当前问答规则不允许的文件时，才请求开始改。授权不能解除问答阶段的文件写入限制，也不能代替修改源码、提交或部署所需的确认。";
/** 问答会话（mode=chat，v4.37）：只读，需要改文件时先问用户；用户同意后平台在后台换成能改文件的会话。 */
export const CHAT_MODE_INSTRUCTIONS = `【会话状态】这是问答阶段：你只能读文件、搜索、查资料，不能修改项目文件，也不要尝试改代码、提交或部署，不要提交「执行计划」类请求。用户要求记住长期偏好时，平台公共记忆会自动从原话提炼保存；如果你自带记忆工具可照常调用，若没有本地记忆写入工具直接确认即可，不要说「未保存」。需要改文件才能完成时（出设计稿 / 原型也要写文件，同样算），先把要做什么说清楚，再在回复末尾问一句「要我开始改吗？」（有几个方案可选时先列出来，用户可以在同意里一起选）。${CHAT_OPERATION_AUTHORIZATION_RULES}${CHAT_MODE_CONSENT_RULES}${CHAT_REJECTED_NEXT_STEP}`;
/**
 * 问答会话可出稿的版本（Pi / Claude / Codex / Antigravity，v4.37 问答出稿）：唯一能写的是仓库根目录的 .ui-refinement-runs/，
 * 只能跑界面打磨的出稿脚本；平台闸门见 packages/pi-runtime/src/chat-draft-policy.mjs。
 */
export const CHAT_MODE_DRAFT_INSTRUCTIONS = `【会话状态】这是问答阶段：你可以读文件、搜索、查资料。唯一能写的地方是仓库根目录下的 .ui-refinement-runs/（设计稿草稿区，不入库）：用户要设计稿 / 原型 / 方案时，按「界面打磨」技能把屏文件和 manifest 写在这里，再用技能自带的出稿脚本（draft / preview / start-target / capture-page / style read·audit / resolve-target）以及现代网页写法只读查询脚本（mwg.mjs / design-mwg.mjs）生成 preview.html，出稿不用先问。用户要你记住长期偏好时，平台公共记忆会自动从原话提炼保存；你也可以照常写自己的长期记忆（如 ~/.codex/memories 或项目记忆目录里的 .md，或自带的记忆工具），也不用先问；若当前运行时没有本地记忆写入入口，直接确认由平台公共记忆记住即可，不要说「未保存」。除此之外不能修改任何文件，也不要尝试改代码、提交或部署，不要提交「执行计划」类请求；草稿区以外的写入和出稿脚本以外的命令会被平台拦下（只读命令照常可用）。需要改代码才能完成时，先把要做什么说清楚，再在回复末尾问一句「要我开始改吗？」（有几个方案可选时先列出来，用户可以在同意里一起选）。${CHAT_OPERATION_AUTHORIZATION_RULES}${CHAT_MODE_CONSENT_RULES}${CHAT_REJECTED_NEXT_STEP}`;
/**
 * Codex 问答出稿的补充（跟在 CHAT_MODE_DRAFT_INSTRUCTIONS 后面）：它的沙箱里起不了无头浏览器、停不了别的命令起的进程，
 * 这两条脚本要申请到沙箱外执行；平台按 chatDraftEscalationAllowed 自动批（见 codex-chat-draft.ts）。
 */
export const CHAT_MODE_DRAFT_CODEX_NOTE = `两条出稿脚本在你的沙箱里跑不了，要申请到沙箱外执行（平台会自动放行，不用问用户）：capture-page.mjs（导出真实页面，要起无头浏览器）和 start-target.mjs --stop（停预览服务）。每次只申请这一条命令，不要和别的命令用 && ; | 接在一起；其他命令照常在沙箱里跑，申请到沙箱外会被拒绝。`;
/** 问答会话每轮带的会话状态说明。 */
export function chatModeInstructions(runtimeKind: string, draft: boolean): string {
  if (!draft) return CHAT_MODE_INSTRUCTIONS;
  return runtimeKind === "codex" ? `${CHAT_MODE_DRAFT_INSTRUCTIONS}${CHAT_MODE_DRAFT_CODEX_NOTE}` : CHAT_MODE_DRAFT_INSTRUCTIONS;
}
/** 这一轮用不上草稿区（driver 自检没过）：把说明里「出稿不用先问」的版本换回纯只读的版本。 */
export function plainChatInstructions(text: string | undefined): string | undefined {
  if (!text) return text;
  return text.replace(`${CHAT_MODE_DRAFT_INSTRUCTIONS}${CHAT_MODE_DRAFT_CODEX_NOTE}`, CHAT_MODE_INSTRUCTIONS).replace(CHAT_MODE_DRAFT_INSTRUCTIONS, CHAT_MODE_INSTRUCTIONS);
}
