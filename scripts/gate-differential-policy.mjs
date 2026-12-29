// 差分门禁的分档与放行策略（docs/requirements/deploy-gate-differential）。
//
// 档位用路径规则表达：平台核心（不是独立小应用）稳定新增失败一律拦；
// 独立小应用（apps/<非 web>/…）只有这次改动直接碰了它自己的目录才拦，仅被共用文件间接牵连时只告警不拦。
// 改这个文件会改变门禁的策略哈希，旧的通过记录不再复用；切换模式用 PI_AGENT_GATE_MODE=absolute|differential。
export const DIFFERENTIAL_POLICY_VERSION = 1;
export const DEFAULT_GATE_MODE = 'differential';
export const RED_LIST_OVERDUE_MS = 3 * 86_400_000;
/** 差分判定前已经串行复跑确认稳定复现（当前实现是一次重跑仍红即视为稳定）。 */
export const STABLE_REPRO_COUNT = 1;

export function gateMode(env = process.env) {
  const v = String(env?.PI_AGENT_GATE_MODE ?? '').trim().toLowerCase();
  return v === 'absolute' ? 'absolute' : DEFAULT_GATE_MODE;
}

/** 独立小应用（apps/<非 web>/…）的名字；平台核心返回 null。 */
export function standaloneAppOf(file) {
  return /^apps\/(?!web\/)([^/]+)\//.exec(file)?.[1] ?? null;
}

/**
 * 差分判定：候选红、线上绿且稳定复现才拦；线上同样红放行；复跑通过是偶发；独立小应用仅被共用文件牵连只告警。
 * live 是线上基线失败用例名 Map<文件, Set<用例名>>（没有该文件或绿为空），未知时传 null（按新增失败处理）。
 */
export function differentialVerdict({ file, names, rerunRed, live, changedFiles = [] }) {
  const app = standaloneAppOf(file), tier = app ? 'app' : 'core';
  if (!rerunRed) return { file, tier, verdict: 'flaky-warn' };
  const redOnLive = live && (live.has(file)
    ? isLiveSameRed(live.get(file), names)
    : false);
  if (live && redOnLive) return { file, tier, verdict: 'waive' };
  if (app && !changedFiles.some(f => f.startsWith(`apps/${app}/`))) return { file, tier, verdict: 'warn-indirect' };
  return { file, tier, verdict: 'block' };
}

/** 文件级失败（加载报错、认不出具体用例）：线上同一文件也红就算同样红。 */
export const ANY_FAILURE = '*';

/**
 * 候选失败的每条用例线上都红才算「线上同样红」；线上没有这个文件、或线上绿的用例返回 false。
 * names 为空（文件级失败）时只认线上也有文件级失败或至少一条失败。
 */
function isLiveSameRed(liveNames, names) {
  const live = liveNames instanceof Set ? liveNames : new Set(liveNames ?? []);
  if (!live.size) return false;
  if (live.has(ANY_FAILURE)) return true;
  const mine = names instanceof Set ? [...names] : [...(names ?? [])];
  if (!mine.length) return live.size > 0;
  return mine.every(name => live.has(name));
}
