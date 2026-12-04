/**
 * 自愈分层（设置 → 自愈 → 定时任务）：平台的每个定时任务都归到某一层，
 * 一层只回答一个问题——「这东西坏了，靠什么把它弄回来」。
 *
 * 六层（用户 2026-11-30 定）：
 * 1. 主机进程自愈：进程 / 备份 / 孤儿清理这类常驻守护，挂了就拉起来，不碰代码；
 * 2. UI 自愈：高访问量页面界面升级了才核对增量，按设计原则出新方案交人审核；
 * 3. 报错自愈：按报错修，同类报错累计到阈值、ROI 为正才走修复，修不动的交人审，出每晚报错自愈报告；
 * 4. 版本自愈：跟版本、测试和额度窗口走（runtime 落后版本自动升、每晚全量回归必须跑完、Codex 额度 reset 扫描）；
 * 5. 指标自愈：人定的核心指标掉下来就查（CI 部署过去 20 次成功率/次均成功耗时、会话缓存过去 5 次首调命中率累计异常、连接线路近 1 小时中断次数与网速/延迟）；
 * 6. 数据自愈：平台自己要用的数据自己刷新、缺了重跑（行情、公共记忆）。
 *
 * 分层的边界是**判定依据**，不是板块：板块（boards.ts）按报错归属聚合证据，分层按「触发条件」聚合任务，
 * 两者互不替代——同一条报错归哪个板块，不会因为它被哪个定时任务扫到而改变。
 * 还没做出来的能力写成 planned（页面上显示「待接入」），不假装已经在跑。
 */
import { UI_REVIEW_LIMITS } from "./ui-review.js";

export type SelfHealLayerId = "host" | "ui" | "error" | "version" | "metric" | "data";

/** 这一层里已经规划、但还没接上的能力：页面显示「待接入」，不占任务行。 */
export interface PlannedCapability {
  id: string;
  name: string;
  /** 什么时候跑 */
  schedule: string;
  /** 什么条件下才真的启动 */
  gate: string;
  /** 跑完给什么 */
  report: string;
  /** 页面上要说明的现状 / 缺口 */
  note: string;
}

export interface SelfHealLayerDef {
  id: SelfHealLayerId;
  /** 序号 + 名字，页面上直接显示（「1 主机进程自愈」） */
  name: string;
  /** 一句话职责：这层管什么、不管什么 */
  goal: string;
  /** 触发方式 */
  trigger: string;
  /** 启动门槛：不是所有异常都动手 */
  gate: string;
  /** 产出 */
  report: string;
  planned: readonly PlannedCapability[];
}

/** 各层只写一处的门槛。UI 自愈不再看版本差（2026-12-01 改为按页面文件自上次检查后有界面改动，限额见 ui-review.ts 的 UI_REVIEW_LIMITS）。 */
export const LAYER_THRESHOLDS = {
  /** runtime 落后多少个版本才自动升级 */
  runtimeVersions: 10,
  /** 同一指标窗口内累计几次异常才启动调查（会话缓存过去 5 次中累计 2 次低于基线；与报错自愈「连续 2 次失败转人工」同一口径） */
  metricStreak: 2,
} as const;

export const SELF_HEAL_LAYERS: readonly SelfHealLayerDef[] = [
  {
    id: "host",
    name: "1 主机进程自愈",
    goal: "让服务活着：主进程、硬盘水位、备份主机、孤儿进程。只看运行状态，不改代码，也不调模型。",
    trigger: "常驻守护（KeepAlive）+ 秒级到分钟级轮询（30 秒 / 60 秒 / 5 分钟），重启后自动补上",
    gate: "进程退出 / 健康探测失败 / 硬盘可用 < 20 GB 或使用率 ≥ 88% 才动手；恢复动作是拉起 / 激活 / 按白名单清理（回升至 ≥ 25 GB 且 < 85% 停止）",
    report: "主进程守护与硬盘水位实时展示，清理记录落盘留痕；异常或自动清理发服务通知",
    planned: [],
  },
  {
    id: "ui",
    name: "2 UI 自愈",
    goal: "高访问量页面的界面升级了才检查界面：只核对这次升级的增量，存量问题不反复处理。",
    trigger: `每晚 03:00 随报错夜检一起跑（近 ${UI_REVIEW_LIMITS.visitWindowDays} 天前 ${UI_REVIEW_LIMITS.topPages} 高访问页 + 今日前 ${UI_REVIEW_LIMITS.todayTopPages} + 全局导航）`,
    gate: `页面自己的前端文件自上次检查后有界面改动才核对；每晚最多检查 ${UI_REVIEW_LIMITS.maxPagesPerNight} 个页面、出 ${UI_REVIEW_LIMITS.maxPlansPerNight} 条方案`,
    report: "界面巡检结论：不符合交互四原则（删除 / 分组 / 隐藏 / 勿增实体）或整体视觉风格的地方 + 新设计方案，全部待你审核，批准后才改、再点确认部署；点「不修复」会记成界面裁定，同类问题以后不再出方案",
    planned: [],
  },
  {
    id: "error",
    name: "3 报错自愈",
    goal: "按报错修：同类报错攒够了、修得值才动手；修不动的交人审。",
    trigger: "每晚 03:00 报错夜检；今晚的测试没跑完也会在这里提醒",
    gate: `同类报错累计 ≥ ${LAYER_THRESHOLDS.metricStreak} 次且 ROI（收益 ÷ 投入）为正；每轮最多 5 个修复会话`,
    report: "每晚报错自愈报告：扫了多少条、几条结论、修复 / 待审 / 不修",
    planned: [],
  },
  {
    id: "version",
    name: "4 版本自愈",
    goal: "跟版本、测试和额度窗口走：runtime 落后太多就升级，每晚那轮全部测试必须跑完。",
    trigger: "每天 09:00 查 runtime 版本；每晚 03:00 跑全部测试；每天 23:30 扫描 Codex 额度重置",
    gate: `落后超过 ${LAYER_THRESHOLDS.runtimeVersions} 个版本才自动升级；测试只在 03:00–07:00 窗口内跑，有部署排队先让部署`,
    report: "升级结果、测试结果与额度窗口记录（设置 → 运行时接入 / 用量里看）",
    planned: [],
  },
  {
    id: "metric",
    name: "5 指标自愈",
    goal: "人定的核心指标掉下来就查：CI 部署（过去 20 次成功率与次均成功耗时）、会话缓存（过去 5 次首调命中率）、连接线路（近 1 小时中断次数与网速/延迟，含 Web/自有域名 SSE）、外部写入（按 runtime 统计近 1 小时独立冲突）。",
    trigger: "实时触发（缓存异常落盘或外部写入冲突达到阈值即时发起 / 每 5 分钟巡检 CI 部署近 20 次与连接线路 / 外部写入近 1 小时，同指标 30 分钟冷却）+ 每晚 03:00 兜底复查；排序校准（03:00）与每周部署复盘（周一 10:00）",
    gate: `CI 部署过去 20 次（≥5 次有效部署）成功率 < 80% 或次均成功耗时 > 10 分钟；会话缓存过去 5 次首调命中率低于基线累计 ≥ ${LAYER_THRESHOLDS.metricStreak} 次（同版本前缀漂移单次触发）；连接线路近 1 小时按网络环境分档判定（局域网/P2P/自建中继/公共中继/Web SSE），自动修复但部署前须人类确认；外部写入按 runtime 分组，近 1 小时 ≥3 次独立冲突触发，重复拦截不重复计数`,
    report: "指标自愈报告：指标当前水位、超标幅度、证据包、查到什么根因与修复结果",
    planned: [],
  },
  {
    id: "data",
    name: "6 数据自愈",
    goal: "平台自己要用的数据自己刷新，缺了、过期了就重跑。",
    trigger: "每天 06:10 行情刷新；每天 03:30 公共记忆提炼",
    gate: "数据过期 / 缺失才重跑，跑完对账条数",
    report: "数据自愈报告：刷新了几条、缺了什么（暂以任务运行状态为准）",
    planned: [],
  },
] as const;

export const layerById = (id: string): SelfHealLayerDef | undefined => SELF_HEAL_LAYERS.find((l) => l.id === id);

/**
 * 结论来源 → 自愈层：每日体检列表里「这一层检测了多少条、修好几条、等你决定几条」按它归。
 * 报错统计 / 链路分诊 / 用户上报都是「按报错修」，归 3 报错自愈；缓存告警与 CI 部署指标异常归 5 指标自愈；
 * 门禁 flaky（改测试）归 4 版本自愈；界面巡检归 2 UI 自愈。1 主机进程 / 6 数据这两层目前不产出结论，
 * 页面照实显示 0 或「待接入」，不硬凑数字。
 */
const LAYER_OF_SOURCE: Record<string, SelfHealLayerId> = { stats: "error", trace: "error", report: "error", cache: "metric", metric: "metric", flaky: "version", server: "error", host: "host", ui: "ui" };
export const layerOfSource = (source: string): SelfHealLayerId => LAYER_OF_SOURCE[source] ?? "error";
export const isLayerId = (id: unknown): id is SelfHealLayerId => typeof id === "string" && SELF_HEAL_LAYERS.some((l) => l.id === id);

/**
 * 定时任务 → 层。按任务 id 登记（去掉 launchd 前缀 / 序号），
 * 没登记过的任务再按「应用 + 场景 + 名字」猜，猜不出来返回 undefined（页面归「未分层」，不硬塞）。
 */
const TASK_LAYERS: Record<string, SelfHealLayerId> = {
  "web-supervisor": "host",
  "disk-guard": "host",
  "health-guard": "host",
  "backup-host-activation": "host",
  "nightly-orphan-cleanup": "host",
  "playwright-daemon-reaper": "host",
  "self-heal-nightly": "error",
  "nightly-regression": "version",
  "nightly-regression-check": "error",
  "codex-reset-nightly": "version",
  "runtime-updates-daily": "version",
  "metric-self-heal": "metric",
  "note-ranking-calibration": "metric",
  "deploy-review": "metric",
  "position-guard-data-refresh": "data",
  "public-memory-pipeline": "data",
};

/** 平台任务 id 会带 `pi-agent:` / `com.pi-agent.` 前缀和 `:2` 序号，比对前先剥掉。 */
export const normalizeTaskId = (id: string): string =>
  String(id || "").replace(/^pi-agent:/, "").replace(/^com\.pi-agent\./, "").replace(/:\d+$/, "");

/** 猜不出来时的兜底：只认很明确的场景词，剩下的交给「未分层」。 */
export function layerOfTask(task: { id: string; app?: string; scene?: string; name?: string }): SelfHealLayerId | undefined {
  const known = TASK_LAYERS[normalizeTaskId(task.id)];
  if (known) return known;
  const text = `${task.app ?? ""} ${task.scene ?? ""} ${task.name ?? ""}`.toLowerCase();
  if (/健康|守护|guard|备份|backup|孤儿|orphan|进程|process|硬盘|磁盘|disk|supervisor/.test(text)) return "host";
  if (/\bui\b|界面|规范/.test(text)) return "ui";
  if (/回归|regression|版本|version|升级|upgrade|额度|reset/.test(text)) return "version";
  if (/报错|debug|自愈|error|故障|分诊/.test(text)) return "error";
  if (/指标|metric|性能|缓存|cache|排序|ranking|部署复盘|deploy-review/.test(text)) return "metric";
  if (/数据|行情|记忆|memory|pipeline|刷新/.test(text)) return "data";
  return undefined;
}
