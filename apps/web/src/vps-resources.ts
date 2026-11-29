/**
 * 基础设施资源（v3.x）：把一台自购 VPS（当前是搬瓦工 / BandwagonHost）当成资源页里的一行。
 *
 * 边界：
 *   - 凭据只存在平台数据目录下的 0600 文件里（<dataDir>/resources/bandwagon.json），页面只显示指纹；
 *   - 读取只用服务商的只读接口（KiwiVM getServiceInfo），参数走查询串，不写日志、不回页面；
 *   - KiwiVM 接口不返回账单字段，到期日只能人工登记，所以单独存 nextDue 并在页面上标「待核对」。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BalanceView, ServiceStatus } from "./resources.js";
import { BALANCE_STALE_MS, serviceStatus } from "./resources.js";

export const BANDWAGON_SERVICE = "bandwagon";
export const BANDWAGON_LABEL = "搬瓦工（BandwagonHost）";
export const BANDWAGON_CONSOLE_URL = "https://kiwivm.64clouds.com/main.php";
/** 只读服务信息接口：不传任何写操作参数，KiwiVM 侧不会开关机或重装 */
export const BANDWAGON_API = "https://api.64clouds.com/v1/getServiceInfo";
/** 页面上说明的接口来源（不含 VEID / API Key） */
export const BANDWAGON_SOURCE = `GET ${BANDWAGON_API}`;

export interface BandwagonConfig {
  veid: string;
  apiKey: string;
  /** 人工登记的到期日（YYYY-MM-DD）；服务商接口读不到账单日期 */
  nextDue?: string;
  /** 到期日还没在服务商面板核对过 */
  nextDueUnverified?: boolean;
  /** 备注：账单周期等已知但非权威的信息 */
  note?: string;
  consoleUrl?: string;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const VEID_ONLY = /^\d{4,9}$/;

export function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_ONLY.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}

/** 凭据文件：只读解析 + 只改到期日（原子替换，权限 0600）。 */
export class BandwagonConfigStore {
  constructor(private readonly file: string) {}

  path(): string { return this.file; }

  /** 文件不存在、内容不合法或字段缺失时都当作「没配置」，不猜凭据。 */
  read(): BandwagonConfig | undefined {
    if (!existsSync(this.file)) return undefined;
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(this.file, "utf8")); } catch { return undefined; }
    const d = raw as Partial<BandwagonConfig> | undefined;
    if (!d || typeof d !== "object") return undefined;
    const veid = typeof d.veid === "string" ? d.veid.trim() : typeof d.veid === "number" ? String(d.veid) : "";
    const apiKey = typeof d.apiKey === "string" ? d.apiKey.trim() : "";
    if (!VEID_ONLY.test(veid) || !apiKey) return undefined;
    return {
      veid, apiKey,
      ...(isDateOnly(d.nextDue) ? { nextDue: d.nextDue } : {}),
      ...(d.nextDueUnverified === true ? { nextDueUnverified: true } : {}),
      ...(typeof d.note === "string" && d.note.trim() ? { note: d.note.trim() } : {}),
      ...(typeof d.consoleUrl === "string" && d.consoleUrl.startsWith("https://") ? { consoleUrl: d.consoleUrl } : {})
    };
  }

  /** 只改到期日登记，不碰凭据；写完立刻 0600。 */
  setNextDue(nextDue: string | undefined): BandwagonConfig {
    const current = this.read();
    if (!current) throw new Error("还没有搬瓦工的凭据文件，先写入 VEID 与 API Key");
    if (nextDue !== undefined && !isDateOnly(nextDue)) throw new Error("到期日要写成 YYYY-MM-DD");
    const next: BandwagonConfig = {
      veid: current.veid, apiKey: current.apiKey,
      ...(nextDue ? { nextDue } : {}),
      ...(current.note ? { note: current.note } : {}),
      ...(current.consoleUrl ? { consoleUrl: current.consoleUrl } : {})
    };
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
    return next;
  }

  /** 文件权限是否是「只有自己能读」——详情页如实说明凭据在哪、权限对不对。 */
  permissions(): string | undefined {
    try { return `0${(statSync(this.file).mode & 0o777).toString(8)}`; } catch { return undefined; }
  }
}

/** 页面上的凭据摘要：来源类别 + 不可逆指纹，不含密钥。 */
export function bandwagonCredentialView(config: BandwagonConfig | undefined, filePerm?: string) {
  if (!config) return { configured: false as const };
  return {
    configured: true as const,
    source: "local-file" as const,
    sourceDetail: `平台数据目录本机文件${filePerm ? `（权限 ${filePerm}）` : ""}`,
    fingerprint: `sha256:${createHash("sha256").update(config.apiKey).digest("hex").slice(0, 12)}`
  };
}

const GiB = 1024 ** 3;

function dayText(epochSeconds: number): string | undefined {
  const t = epochSeconds * 1000;
  return Number.isFinite(t) && t > 0 ? new Date(t).toISOString().slice(0, 10) : undefined;
}

interface ServiceInfo {
  error?: number;
  message?: string;
  hostname?: string;
  node_datacenter?: string;
  node_location?: string;
  plan?: string;
  os?: string;
  data_counter?: number;
  plan_monthly_data?: number;
  data_next_reset?: number;
  ip_addresses?: string[];
  suspended?: boolean;
  ve_status?: string;
}

/**
 * 只读读取服务信息并转成资源页的「余额/额度」形态：
 * 金额列放流量（本周期已用 / 套餐额度），账期放流量重置日，机房与套餐进 scope。
 */
export async function readBandwagon(
  config: BandwagonConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<Omit<BalanceView, "fetchedAt" | "stale" | "consoleUrl" | "source">> {
  const url = `${BANDWAGON_API}?veid=${encodeURIComponent(config.veid)}&api_key=${encodeURIComponent(config.apiKey)}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let status = 0;
  let body: unknown;
  try {
    const res = await fetchImpl(url, { method: "GET", headers: { accept: "application/json" }, signal: ctl.signal });
    status = res.status;
    body = await res.json().catch(() => undefined);
  } finally {
    clearTimeout(timer);
  }
  if (status !== 200) {
    return { status: "unavailable", reason: status === 403 || status === 401 ? `无权限（HTTP ${status}）：检查 KiwiVM 的 API 允许 IP 是否包含本机出口 IP` : `服务商返回 HTTP ${status}` };
  }
  const info = body as ServiceInfo | undefined;
  if (!info || typeof info !== "object") return { status: "unavailable", reason: "返回内容无法解析" };
  if (typeof info.error === "number" && info.error !== 0) {
    return { status: "unavailable", reason: `服务商报错 ${info.error}：${info.message ?? "未知原因"}` };
  }
  const used = typeof info.data_counter === "number" ? info.data_counter / GiB : undefined;
  const plan = typeof info.plan_monthly_data === "number" ? info.plan_monthly_data / GiB : undefined;
  const amounts = [
    ...(used !== undefined ? [{ label: "本周期已用流量", value: Number(used.toFixed(1)), unit: "GiB" }] : []),
    ...(plan !== undefined ? [{ label: "套餐月流量", value: plan, unit: "GiB" }] : [])
  ];
  const reset = typeof info.data_next_reset === "number" ? dayText(info.data_next_reset) : undefined;
  return {
    status: "ok",
    scope: [info.node_datacenter || info.node_location, info.plan].filter(Boolean).join(" · ") || `VEID ${config.veid}`,
    ...(amounts.length ? { amounts } : {}),
    ...(reset ? { period: `流量 ${reset} 重置` } : {}),
    ...(info.suspended === true ? { reason: "服务商侧显示已暂停（suspended）" } : {})
  };
}

/**
 * 资源页里的搬瓦工一行：状态语义与模型余额一致（未配置 / 未读取 / 最近读取成功 / 最近读取失败），
 * 「最近调用」列显示最近一次读取时间，「用量」列不按调用次数算。
 */
export function bandwagonServiceStatus(input: {
  config: BandwagonConfig | undefined;
  filePerm?: string;
  cached?: BalanceView & { lastOk?: BalanceView };
  now: number;
}): ServiceStatus {
  const { config, cached, now } = input;
  // 读取失败或缓存过期时回退到上次成功值并标 stale：和余额列的规则一致，不把旧值当成实时
  const shown = cached?.status === "ok" ? cached : cached?.lastOk;
  const aged = shown?.fetchedAt ? now - Date.parse(shown.fetchedAt) > BALANCE_STALE_MS : false;
  const stale = !!cached && (cached.status !== "ok" || aged);
  const state: ServiceStatus["state"] = !config ? "not-configured"
    : !cached ? "configured-unverified"
      : cached.status !== "ok" ? "last-failed"
        : aged ? "stale" : "last-ok";
  const row = serviceStatus({
    service: BANDWAGON_SERVICE, kind: "infra", label: BANDWAGON_LABEL,
    credential: bandwagonCredentialView(config, input.filePerm),
    calls: [], roles: [{ role: "代理节点（xray-bandwagon.service）" }, { role: "备用入口与站点托管" }],
    now
  });
  const consoleUrl = config?.consoleUrl ?? BANDWAGON_CONSOLE_URL;
  const balance: BalanceView = shown
    ? {
        ...shown,
        consoleUrl, source: BANDWAGON_SOURCE,
        ...(stale ? { stale: true } : {}),
        ...(cached && cached.status !== "ok" && cached.reason ? { reason: `最近一次读取失败：${cached.reason}；显示的是上次成功读取的值` } : {})
      }
    : { status: "not-refreshed", consoleUrl, source: BANDWAGON_SOURCE, ...(cached?.reason ? { reason: cached.reason } : {}) };
  return {
    ...row,
    state,
    balance,
    ...(config ? { infra: { veid: config.veid, ...(config.nextDue ? { nextDue: config.nextDue } : {}), ...(config.nextDueUnverified ? { nextDueUnverified: true } : {}), ...(config.note ? { note: config.note } : {}), consoleUrl } } : {})
  };
}
