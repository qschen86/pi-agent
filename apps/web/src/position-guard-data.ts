/**
 * 股票策略行情刷新：美股收盘后抓一次东财日线 + CBOE VIX，出了新交易日就提交并登记空闲部署。
 *
 * 时间选北京时间 06:10：美股 16:00 收盘，冬令时（EST）是北京 05:00、夏令时（EDT）是 04:00，
 * 06:10 在两种时制下都留够东财出日线的余量，同时不打扰深夜的会话。
 *
 * - 只让当前在线槽位跑（notes / 部署数据只该有一个写者），旧槽位启动的进程直接跳过；
 * - 没出新 K 线（假期、数据源还没更新）和抓取失败（数据源限流/空响应）都 30 分钟后重试，最多 3 次；
 *   只有重试用完还是失败才发通知，且同一个北京日期只留一条（东财限流那阵子一天刷好几条「行情刷新失败」）；
 * - 服务过点才启动的话，启动 5 分钟后补跑一次，避免重启吞掉当晚的更新；
 * - 预热的槽位在切换流量前不算在线，这时到点会等一会儿再试（每 10 分钟，最多 6 次），切过来之后补跑当天；
 * - 同一个北京时间日期只跑一次，避免补跑和定时器各来一遍；
 * - 纽约周末、美股盘中不抓（盘中日线不是收盘价），也不发通知；
 * - 休市日「没有新交易日」只写日志：周末和假日天天发失败通知等于噪音，数据多日不更新的问题由面板自己的 48h 时效规则暴露。
 */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { dailyBeijingSchedule, registerPlatformScheduledTask } from "./platform-scheduled-tasks.js";
import { beijingDateKey, beijingRunToday, nextBeijingRunAt } from "./platform-time.js";
import { TASK_ID } from "../../../scripts/position-guard-data-refresh.mjs";

export { TASK_ID };

export type PositionGuardRefreshStatus = "updated" | "committed" | "stale" | "queued" | "failed" | "locked" | "market-open" | "closed";

/** 这两种不是「今天就这样了」：盘中要等收盘，锁要等上一次跑完，之后再试。 */
const TRANSIENT_STATUSES = new Set<PositionGuardRefreshStatus>(["market-open", "locked"]);
/** 这两种先重试再下结论：没有新 K 线可能是数据源还没出，抓取失败可能是数据源一时限流。 */
const RETRYABLE_STATUSES = new Set<PositionGuardRefreshStatus>(["stale", "failed"]);

export interface PositionGuardRefreshResult {
  status: PositionGuardRefreshStatus;
  sha?: string;
  usDate?: string | null;
  hkDate?: string | null;
  detail?: string;
  request?: string | null;
}

export interface PositionGuardDataSchedulerOptions {
  run: () => Promise<PositionGuardRefreshResult>;
  isServing: () => Promise<boolean>;
  notify?: (result: PositionGuardRefreshResult) => void;
  log?: (message: string) => void;
  now?: () => Date;
  catchUpDelayMs?: number;
  retryDelayMs?: number;
  maxAttempts?: number;
  servingRetryDelayMs?: number;
  maxServingRetries?: number;
  sessionRetryDelayMs?: number;
  maxSessionRetries?: number;
}

export const RUN_HOUR = 6;
export const RUN_MINUTE = 10;

/** 哪些结果值得发通知：成功上线的前一步、以及彻底失败；跳过和排队只写日志。 */
export function shouldNotify(status: PositionGuardRefreshStatus): boolean {
  return status === "updated" || status === "failed";
}

/**
 * 通知文案：同一个北京日期同一个结局只留一条。
 * 服务通知按 id 去重，原来 id 带 ISO 时间戳，一天里每个槽位重启补跑都加一条，看着像刷屏。
 */
export function positionGuardNotice(result: PositionGuardRefreshResult, now: Date = new Date()) {
  const day = beijingDateKey(now);
  const updated = result.status === "updated";
  return {
    id: `position-guard-data:${updated ? "updated" : "failed"}:${day}`,
    app: "股票策略",
    scene: "position-guard-data" as const,
    title: updated ? "行情已更新，已登记部署" : "行情刷新失败",
    body: updated
      ? `美股 ${result.usDate ?? "-"} / 港股 ${result.hkDate ?? "-"} 收盘快照已提交（${(result.sha ?? "").slice(0, 7) || "-"}），空闲时自动上线。`
      : (result.detail ?? "未知原因"),
    href: "#/position-guard",
    at: now.toISOString()
  };
}

/**
 * 在子进程里跑刷新脚本，结果取输出里最后一行 JSON。
 * 必须异步：脚本要抓东财 / CBOE 行情，一次近一分钟；用 spawnSync 会把整个后端事件循环堵住那么久——
 * 所有接口无响应（页面「读取超时」），部署脚本问「有没有会话在跑」也拿不到答案（返回 000）而整次部署失败。
 * 每次部署后新进程 5 分钟补跑一次，所以每次部署都会撞上。
 */
export function runPositionGuardRefreshScript(
  repo: string,
  opts: { script?: string; timeoutMs?: number } = {}
): Promise<PositionGuardRefreshResult> {
  const script = opts.script ?? join(repo, "scripts", "position-guard-data-refresh.mjs");
  return new Promise((resolve) => {
    execFile(
      process.execPath, [script],
      { cwd: repo, encoding: "utf8", timeout: opts.timeoutMs ?? 20 * 60_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, PI_AGENT_REPO: repo } },
      (error, stdout, stderr) => {
        const line = String(stdout ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{")).pop();
        if (!line) {
          const code = (error as (NodeJS.ErrnoException & { killed?: boolean }) | null)?.code;
          const killed = (error as { killed?: boolean } | null)?.killed;
          resolve({ status: "failed", detail: String(stderr ?? "").trim().slice(-300) || (killed ? "刷新脚本超时被终止" : `刷新脚本退出码 ${code ?? "?"}`) });
          return;
        }
        try { resolve(JSON.parse(line) as PositionGuardRefreshResult); }
        catch { resolve({ status: "failed", detail: "刷新脚本输出解析失败" }); }
      }
    );
  });
}

export function startPositionGuardDataScheduler(options: PositionGuardDataSchedulerOptions): () => void {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => {});
  const retryDelayMs = options.retryDelayMs ?? 30 * 60_000;
  const maxAttempts = options.maxAttempts ?? 3;

  registerPlatformScheduledTask({
    id: TASK_ID,
    schedule: dailyBeijingSchedule(RUN_HOUR, RUN_MINUTE),
    app: "产物",
    scene: "数据更新",
    name: "股票策略行情刷新",
    description: "美股收盘后抓东方财富日线 + CBOE VIX/VIX3M；出了新交易日就提交 js/data.js 并登记空闲部署，假期跳过。",
    source: "apps/web/src/position-guard-data.ts"
  });

  const servingRetryDelayMs = options.servingRetryDelayMs ?? 10 * 60_000;
  const maxServingRetries = options.maxServingRetries ?? 6;
  const sessionRetryDelayMs = options.sessionRetryDelayMs ?? 60 * 60_000;
  const maxSessionRetries = options.maxSessionRetries ?? 6;

  let timer: NodeJS.Timeout | undefined;
  let catchUp: NodeJS.Timeout | undefined;
  let retry: NodeJS.Timeout | undefined;
  let waitServing: NodeJS.Timeout | undefined;
  let lastDay: string | undefined;
  let stopped = false;

  const attempt = async (attemptNo: number): Promise<PositionGuardRefreshResult | undefined> => {
    if (stopped) return undefined;
    let result: PositionGuardRefreshResult;
    try {
      result = await options.run();
    } catch (error) {
      result = { status: "failed", detail: (error as Error).message };
    }
    log(`行情刷新：${result.status}${result.detail ? `（${result.detail}）` : ""}`);
    if (RETRYABLE_STATUSES.has(result.status) && attemptNo < maxAttempts) {
      log(`行情刷新：${Math.round(retryDelayMs / 60_000)} 分钟后重试（第 ${attemptNo + 1}/${maxAttempts} 次）`);
      retry = setTimeout(() => void attempt(attemptNo + 1), retryDelayMs);
      retry.unref?.();
      return undefined;
    }
    if (shouldNotify(result.status)) options.notify?.(result);
    return result;
  };

  /** 到点先看自己是不是在线槽位：预热中的绿槽位等切过来再跑，当天的更新就不会被部署吞掉。 */
  const fire = async (servingTry = 0, sessionTry = 0) => {
    if (stopped) return;
    const day = beijingDateKey(now());
    if (lastDay === day) {
      log("行情刷新：今天已经跑过，跳过");
      return;
    }
    if (!(await options.isServing())) {
      if (servingTry >= maxServingRetries) {
        log("行情刷新：本进程一直不是在线槽位，放弃今天的刷新");
        return;
      }
      log(`行情刷新：本进程不是当前在线槽位，${Math.round(servingRetryDelayMs / 60_000)} 分钟后再看`);
      waitServing = setTimeout(() => {
        void fire(servingTry + 1);
      }, servingRetryDelayMs);
      waitServing.unref?.();
      return;
    }
    lastDay = day;
    const result = await attempt(1);
    if (result?.status === "closed") {
      lastDay = undefined;
      return;
    }
    if (!result || !TRANSIENT_STATUSES.has(result.status)) return;
    // 盘中/锁住都只是「这次不巧」：不算今天跑过，过一会儿再来，别让补跑白白吃掉一次刷新
    lastDay = undefined;
    if (sessionTry >= maxSessionRetries) {
      log("行情刷新：多次都是盘中或上一次没结束，等下次定时");
      return;
    }
    waitServing = setTimeout(() => {
      void fire(servingTry, sessionTry + 1);
    }, sessionRetryDelayMs);
    waitServing.unref?.();
  };

  const schedule = () => {
    if (stopped) return;
    const at = nextBeijingRunAt(now(), RUN_HOUR, RUN_MINUTE);
    timer = setTimeout(() => {
      void fire().finally(schedule);
    }, Math.max(1_000, at.getTime() - now().getTime()));
    timer.unref?.();
  };

  const current = now();
  const todayAt = beijingRunToday(current, RUN_HOUR, RUN_MINUTE);
  if (current.getTime() > todayAt.getTime()) {
    catchUp = setTimeout(() => {
      void fire();
    }, options.catchUpDelayMs ?? 5 * 60_000);
    catchUp.unref?.();
  }
  schedule();

  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(catchUp);
    clearTimeout(retry);
    clearTimeout(waitServing);
  };
}
