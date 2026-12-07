/**
 * 平台定时任务清单：Agent 日历的唯一来源。
 *
 * 两处登记：
 * - 下面的静态清单：平台承诺的固定时间（含 launchd 包装的任务），进程还没启动调度器时也能列出；
 * - 运行时登记 `registerPlatformScheduledTask()`：调度器启动时把自己的实际时间写进来。
 *
 * 新增平台定时任务只要在调度器启动时登记一次，就默认进 Agent 日历，不用再改 agent-calendar.ts；
 * 已经装好的 launchd `com.pi-agent.*` 任务仍由 agent-calendar.ts 自动扫描补充。
 * 同一 id 以运行时登记的为准（例如分诊时间在设置里改过），新 id 追加在后面。
 *
 * 平台内定时器与平台承诺的固定时间一律按北京时间解释（见 platform-time.ts）；
 * launchd 的 StartCalendarInterval 仍按宿主机本地时间触发，扫描时再换算。
 */
export interface PlatformScheduledTaskDefinition {
  id: string;
  /** 平台应用：平台 / 待办 / 会话 / 资源 / 产物 */
  app: string;
  /** 场景：故障诊断、质量保障、可用性、备份、待办推荐… */
  scene: string;
  /** 任务名 */
  name: string;
  /** 标准 RRULE；间隔任务用 FREQ=SECONDLY / MINUTELY 表示 cadence（按北京时间解释） */
  schedule: string;
  /** 平台承诺的固定时间：launchd 用间隔轮询时，日历仍按这个时间展示 */
  canonicalSchedule?: string;
  /** 对应的 launchd 标签；有标签但本机没装时状态记为 unknown */
  launchdLabel?: string;
  description: string;
  /** 本机来源文件 / launchd 标签，只用于诊断，不展示在日历里 */
  source: string;
  /** 这条任务会调模型时标明供应商，事件里会写峰 / 谷计费时段 */
  billing?: "deepseek";
  /** 关闭时（例如 PI_AGENT_TRIAGE=off）不出现在日历里 */
  enabled?: () => boolean;
}

/** 调度器启动时登记自己的时间；只写要覆盖 / 新增的字段。 */
export interface PlatformScheduledTaskRegistration {
  id: string;
  schedule: string;
  app?: string;
  scene?: string;
  name?: string;
  description?: string;
  source?: string;
  canonicalSchedule?: string;
  launchdLabel?: string;
  billing?: "deepseek";
  enabled?: () => boolean;
}

/** 每天北京时间 hour:minute 的 RRULE（平台定时任务的统一写法）。 */
export function dailyBeijingSchedule(hour: number, minute: number): string {
  const h = Number.isFinite(hour) ? Math.max(0, Math.min(23, Math.floor(hour))) : 0;
  const m = Number.isFinite(minute) ? Math.max(0, Math.min(59, Math.floor(minute))) : 0;
  return `RRULE:FREQ=DAILY;BYHOUR=${h};BYMINUTE=${m};BYSECOND=0`;
}

/** 平台自己注册 / 运行的固定时间任务（静态清单）。 */
export function defaultPlatformScheduledTasks(): PlatformScheduledTaskDefinition[] {
  return [
    {
      id: "self-heal-nightly",
      app: "平台",
      scene: "自愈",
      name: "报错夜检",
      schedule: dailyBeijingSchedule(3, 0),
      // 北京 03:00 = UTC 19:00，在 DeepSeek 波谷；补跑若落在峰时会等到波谷。
      description: "每天北京时间 03:00 汇总上次检查至今的报错，按基础板块分析：无感知小修直接安排修复，大改先多模型评估风险收益，有感知的改动出方案通知你审核；结果和历史在设置的自愈里。",
      billing: "deepseek",
      source: "apps/web/src/self-heal/service.ts"
    },
    {
      id: "metric-self-heal",
      app: "平台",
      scene: "指标自愈",
      name: "核心指标巡检",
      schedule: "RRULE:FREQ=MINUTELY;INTERVAL=5",
      description: "每 5 分钟巡检过去 20 次 CI 部署成功率（<80%）与次均成功耗时（>10 分钟）、近 1 小时连接线路中断次数与网速/延迟（含 Web/自有域名 SSE，按网络环境分档，自动修复但部署前须人类确认），并与会话缓存近 5 次首调命中率监控联动，超标立即发起指标自愈分析（同指标 30 分钟冷却）。",
      source: "apps/web/src/self-heal/metrics.ts"
    },
    {
      id: "note-ranking-calibration",
      app: "平台",
      scene: "待办推荐",
      name: "排序校准",
      schedule: dailyBeijingSchedule(3, 0),
      // 北京 03:00 = UTC 19:00，同样在 DeepSeek 波谷。
      description: "Web 进程每天北京时间 03:00 按最近的忽略 / 启动 / 完成记录校准推荐排序权重；服务在 03:00 之后才启动、当天还没跑过时，启动 5 分钟后补一次。",
      billing: "deepseek",
      source: "apps/web/src/note-ranking.ts"
    },
    {
      id: "nightly-regression",
      launchdLabel: "com.pi-agent.nightly-regression",
      app: "平台",
      scene: "质量保障",
      name: "每晚跑全部测试",
      schedule: dailyBeijingSchedule(3, 0),
      canonicalSchedule: dailyBeijingSchedule(3, 0),
      description: "每晚北京时间 03:00 起把全部回归用例跑一遍，只在 03:00–07:00 窗口内跑和重试（7 点后是部署高峰，不再占重型名额）；launchd 每小时检查一次，有部署请求排队时先让部署。",
      source: "com.pi-agent.nightly-regression"
    },
    {
      id: "nightly-regression-check",
      launchdLabel: "com.pi-agent.nightly-regression-check",
      app: "平台",
      scene: "质量保障",
      name: "测试没跑完就提醒",
      schedule: "RRULE:FREQ=HOURLY;INTERVAL=1",
      description: "每小时看一眼昨晚那轮全部测试跑完没有，没跑完就投给自愈，由 CI 部署板块分析处置。",
      source: "com.pi-agent.nightly-regression-check"
    },
    {
      id: "deploy-review",
      launchdLabel: "com.pi-agent.deploy-review",
      app: "平台",
      scene: "部署效率",
      name: "每周部署复盘",
      schedule: "RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=10;BYMINUTE=0;BYSECOND=0",
      canonicalSchedule: "RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=10;BYMINUTE=0;BYSECOND=0",
      description: "每周一北京时间 10:00 统计最近 7 天与再往前 7 天的部署数据（提交到上线耗时、失败率、门禁各段耗时、等名额、复用命中、偶发红用例），写成周报；出现明显变差时把结论投给自愈的「平台-CI 部署」板块（判收益、自动修或交人审），数据正常就只写周报，不再单独建复盘会话。launchd 每小时检查一次，错过了会补跑。",
      source: "com.pi-agent.deploy-review"
    },
    {
      id: "web-supervisor",
      launchdLabel: "com.pi-agent.web",
      app: "平台",
      scene: "可用性",
      name: "主进程守护",
      schedule: "KEEPALIVE",
      description: "launchd 常驻监督进程（com.pi-agent.web），Web 槽位进程异常退出后自动拉起并留痕，配合健康守护兜底。",
      source: "com.pi-agent.web"
    },
    {
      id: "disk-guard",
      app: "平台",
      scene: "主机守护",
      name: "硬盘容量守护",
      schedule: "RRULE:FREQ=MINUTELY;INTERVAL=5",
      description: "每 5 分钟检查主机硬盘水位：可用 < 20 GB 或使用率 ≥ 88% 时按白名单安全清理（回升至 ≥ 25 GB 且 < 85% 停止），清理后仍 < 10 GB 或 ≥ 93% 发严重告警。",
      source: "apps/web/src/self-heal/host-guard.ts"
    },
    {
      id: "health-guard",
      launchdLabel: "com.pi-agent.health-guard",
      app: "平台",
      scene: "可用性",
      name: "健康守护",
      schedule: "RRULE:FREQ=SECONDLY;INTERVAL=30",
      description: "每 30 秒检查 Web 服务健康状态，异常时恢复。",
      source: "com.pi-agent.health-guard"
    },
    {
      id: "backup-host-activation",
      launchdLabel: "com.pi-agent.backup-host-activation",
      app: "平台",
      scene: "备份",
      name: "备份主机激活",
      schedule: "RRULE:FREQ=SECONDLY;INTERVAL=60",
      description: "每 60 秒检查备份主机是否需要在空闲时激活。",
      source: "com.pi-agent.backup-host-activation"
    }
  ];
}

const registered = new Map<string, PlatformScheduledTaskRegistration>();

/**
 * 调度器启动时登记自己的实际时间。增量任务只走这一步就默认进 Agent 日历：
 * 不在静态清单里的 id 按「平台 · 平台任务 · id」补充，说明写默认文案。
 */
export function registerPlatformScheduledTask(task: PlatformScheduledTaskRegistration): void {
  if (!task || typeof task.id !== "string" || !task.id.trim()) return;
  if (typeof task.schedule !== "string" || !/^(?:RRULE:|KEEPALIVE$)/i.test(task.schedule.trim())) return;
  registered.set(task.id, { ...task, id: task.id.trim(), schedule: task.schedule.trim() });
}

/** 已登记的运行时任务（按 id 排序，便于测试与诊断）。 */
export function registeredPlatformScheduledTasks(): PlatformScheduledTaskDefinition[] {
  const defaults = new Map(defaultPlatformScheduledTasks().map((task) => [task.id, task]));
  return [...registered.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((task) => mergePlatformTask(task, defaults.get(task.id)));
}

/** 静态清单 + 运行时登记；同一 id 以运行时登记的时间为准，新 id 追加在后面。 */
export function platformScheduledTasks(): PlatformScheduledTaskDefinition[] {
  const merged = new Map<string, PlatformScheduledTaskDefinition>();
  for (const task of defaultPlatformScheduledTasks()) merged.set(task.id, task);
  for (const task of [...registered.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    merged.set(task.id, mergePlatformTask(task, merged.get(task.id)));
  }
  return [...merged.values()];
}

/** 测试用：清掉运行时登记，回到静态清单。 */
export function resetPlatformScheduledTaskRegistry(): void {
  registered.clear();
}

function mergePlatformTask(
  task: PlatformScheduledTaskRegistration,
  base: PlatformScheduledTaskDefinition | undefined
): PlatformScheduledTaskDefinition {
  const launchdLabel = task.launchdLabel ?? base?.launchdLabel;
  const canonicalSchedule = task.canonicalSchedule ?? base?.canonicalSchedule;
  const billing = task.billing ?? base?.billing;
  const enabled = task.enabled ?? base?.enabled;
  return {
    id: task.id,
    app: task.app ?? base?.app ?? "平台",
    scene: task.scene ?? base?.scene ?? "平台任务",
    name: task.name ?? base?.name ?? task.id,
    schedule: task.schedule,
    ...(launchdLabel ? { launchdLabel } : {}),
    ...(canonicalSchedule ? { canonicalSchedule } : {}),
    description: task.description ?? base?.description ?? `平台定时任务 ${task.id}（按北京时间）`,
    source: task.source ?? base?.source ?? task.id,
    ...(billing ? { billing } : {}),
    ...(enabled ? { enabled } : {})
  };
}
