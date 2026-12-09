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

/** 注入给所有非只读/非评测会话的进程清理规范，避免 macOS/BSD pkill 误杀代理与后台服务。 */
export const PROCESS_CLEANUP_INSTRUCTIONS = `进程清理规范：停止临时预览或测试进程时，优先按启动时记录的 PID 或精确监听端口（如 lsof -tiTCP:<port> -sTCP:LISTEN）停止，不要宽泛按路径或用户名批量杀进程。macOS/BSD 下的 pkill/pgrep 选项必须写在匹配词之前，严禁写成 pkill -f <pattern> -u $USER 这类把选项放在匹配词之后的命令（后面的 -u、$USER 会被当成 OR 匹配词，误杀本机代理、隧道和后台服务）。`;
