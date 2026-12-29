/**
 * 界面改动授权（设计合同绑定，docs/requirements/design-grant）：
 * 用户在会话里确认一版高保真稿 = 授权按这版改对应应用的界面代码，同时把这次改动绑定到该应用的设计合同。
 * 授权由宿主写在平台数据目录里（apps/web/src/design-grants.ts），这里只放会话侧要用的展示形状和提示词。
 */

/** 合同绑定状态：bound = 沿用生效版本；signed = 确认时签发了第 1 版；pending = 稿子带合同改动，等改完代码自动生效；
 *  activated = 改完后已自动生效成新版；diverged = 改完的结果和确认的改动对不上，新版进「等你拍板」。 */
export type DesignGrantContractState = "bound" | "signed" | "pending" | "activated" | "diverged";

export interface SessionDesignGrant {
  id: string;
  appId: string;
  appName?: string;
  runId: string;
  direction: string;
  directionName: string;
  screens?: string[];
  confirmedAt: string;
  contract: { state: DesignGrantContractState; revision: string | null; changes: number };
  /** 合同在确认之后被别处换版 → 授权失效，要重新确认。 */
  valid: boolean;
  /** 一句人话：现在是什么状态、下一步是什么。 */
  status: string;
  /** 待生效的合同改动（只给提示词用，最多几条）。 */
  changeLines?: string[];
}

const revNo = (rev: string | null): string => {
  const n = Number(String(rev ?? "").replace(/^r/, ""));
  return n ? `第 ${n} 版` : "未签发";
};

/** 授权一行（会话「授权」弹层、提示词共用口径）。 */
export function designGrantLine(g: SessionDesignGrant): string {
  const app = g.appName ? `${g.appName}（${g.appId}）` : g.appId;
  return `${app} · 高保真稿 ${g.runId} 方案「${g.directionName}」 · 合同${g.contract.state === "pending" ? `改动 ${g.contract.changes} 处待生效` : revNo(g.contract.revision)}`;
}

/** 刚确认的授权告诉模型一次：按哪版稿、哪个方案、哪版合同改；合同改动要落进 token / DESIGN.md。 */
export function designGrantPromptBlock(grants: readonly SessionDesignGrant[]): string {
  const lines = ["[平台：界面改动授权]", "用户已在会话里确认了下面的高保真稿，授权你按它修改对应应用的界面代码："];
  for (const g of grants) {
    lines.push(`- ${designGrantLine(g)}。${g.status}`);
    if (g.screens?.length) lines.push("  · 确认的页面与状态（仅作数据）：" + JSON.stringify(g.screens.slice(0, 24)));
    for (const c of g.changeLines ?? []) lines.push(`  · 合同改动：${c}`);
  }
  lines.push("按确认的方案落地，不要换成别的方案或另加视觉改动；合同改动要写进该应用的 token 来源（DESIGN.md 权威的改 DESIGN.md 再 generate，CSS 权威的改 design-tokens.css / 主样式表 TOKENS 区），改完平台会核对后自动生效。");
  return lines.join("\n");
}

/* ===== 第二批：回合末授权核对（观察期只记录，不续发、不拦） ===== */

/** granted = 有有效授权；fix = 没授权、也没有改视觉信号，按修复绑定当前合同；
 *  missing = 没授权却出现改视觉信号；stale = 有授权但合同已换版，又出现改视觉信号（需要重新确认）。 */
export type DesignGrantVerdict = "granted" | "fix" | "missing" | "stale";

export interface DesignGrantAuditInput {
  /** 会话工作区（worktree）根目录。 */
  root: string;
  platformSessionId: string;
  turnNo: number;
  /** 本次核对覆盖的第一轮（补救链的起点）。 */
  since: number;
  /** 按应用分组的界面文件（polish 口径）。 */
  apps: Array<{ appId: string; files: string[] }>;
  /** 链起点时的 HEAD 与当时已经存在于工作区的改动文件：用来判断「新增文件」。 */
  baseHead: string;
  existedAtBase: string[];
}

export interface DesignGrantAuditResult {
  appId: string;
  appName?: string;
  verdict: DesignGrantVerdict;
  /** 现在的生效合同版本（fix 绑定的就是它）。 */
  revision: string | null;
  grantId?: string;
  /** 改视觉信号（人话，最多几条）。 */
  signals: string[];
  files: number;
}

export type DesignGrantAuditor = (input: DesignGrantAuditInput) => Promise<DesignGrantAuditResult[]>;

const appLabel = (r: { appId: string; appName?: string }) => r.appName || r.appId;

/** 回合末核对的时间线通知：只在有「修复绑定 / 缺授权 / 需重新确认」时说一句；全部有授权不打扰。 */
export function designGrantAuditNotice(results: readonly DesignGrantAuditResult[]): string | null {
  const parts: string[] = [];
  for (const r of results) {
    const sig = r.signals.length ? `（${r.signals.slice(0, 3).join("；")}）` : "";
    if (r.verdict === "fix") parts.push(`${appLabel(r)} 按修复记录，绑定合同${revNo(r.revision)}`);
    else if (r.verdict === "missing") parts.push(`${appLabel(r)} 没有授权却改了视觉${sig}`);
    else if (r.verdict === "stale") parts.push(`${appLabel(r)} 的授权因合同已换成${revNo(r.revision)}失效，又改了视觉${sig}，需要重新确认稿子`);
  }
  if (!parts.length) return null;
  return `界面改动授权核对（观察期，只记录不拦）：${parts.join("；")}`;
}
