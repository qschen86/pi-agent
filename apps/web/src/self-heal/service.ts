/**
 * 报错夜检（docs/requirements/self-heal）：
 * 1. 联合分析：错误统计（工具 / 部署 / 记忆报错）+ 前后端链路分诊，各自把「结论候选」投给自愈（intake）；
 *    缓存监控和门禁 flaky 由自愈直接发问取候选；
 * 2. 按基础板块归类：每个板块一次检查，结论带结果状态（已修复 / 不修复 / 待人类审核 / 修复中 / 评估中 / 处理失败）；
 * 3. 按策略处置：有感知的改动出方案交给人；无感知小修直接开修复会话（修完自动部署）；无感知大改先多模型评估风险收益；
 * 4. 修复会话结束后对账（看会话分支上有没有提交、有没有合进 main），回写结果并发服务通知。
 * 报错来源不再建「平台 / debug」待办：人的决策（批准修复 / 不修复 / 以后忽略这类）只在自愈里做。
 * 时间一律按北京时间；每晚 03:00 定时，启动后如果今天那次还没跑过就补跑（DeepSeek 峰时顺延到波谷）。
 * 跑不跑只看「有没有未处理的新增」：新指纹 / 恶化（次数翻倍、新 runtime、新版本）/ 非「值得做」满 14 天复评。
 * 定时和手动同一套判据：待处理为空就跳过（不发通知，但留下跳过原因，页面上看得到）。
 */
import { dirname } from "node:path";
import { UiDescriptionError, previewRun, readUiPreviewImage, type UiContext, type UiPreview } from "./ui-preview.js";
import { matchUiScenes, uiPlanKey, uiReviewBatch, uiReviewKey, uiScopeError } from "./ui-acceptance.js";
import { randomUUID } from "node:crypto";
import type { ModelInvocationPort } from "@pi-agent/model-port";
import { isPeak, nextOffPeak } from "../deepseek-peak.js";
import { beijingDateKey, beijingParts, beijingRunToday, nextBeijingRunAt } from "../platform-time.js";
import { dailyBeijingSchedule, registerPlatformScheduledTask } from "../platform-scheduled-tasks.js";
import { catchUpWait } from "../diagnostics/scheduler.js";
import type { ErrorStatsService } from "../error-stats/service.js";
import type { Assessment } from "../error-stats/store.js";
import { promoteKey } from "../error-stats/promote.js";
import type { Triage } from "../diagnostics/findings.js";
import { BOARDS, boardById, boardOfFingerprint, boardOfTrace, type BoardId } from "./boards.js";
import { domainOf, domainTitle, DOMAIN_LABEL, type DomainId } from "./domain.js";
import { clusterTitle, incidentClusters, incidentKey, incidentTitle, isIncidentKey, isTransportType, transportClusterKey, transportTypeOfKey } from "./cluster.js";
import { SELF_HEAL_LAYERS, layerOfSource } from "./layers.js";
import { HOST_GUARD_THRESHOLDS, type HostGuardService, type HostGuardSnapshot } from "./host-guard.js";
import type { MetricAlertBundle, MetricSelfHealSnapshot, MetricSuppression } from "./metrics.js";
import type { EffectWatch, EffectWatchService, EffectWatchView, WatchSpec } from "./effect-watch.js";
import { PRINCIPLE_LABEL, routeNameOf, uiIssuesOf, type NormalizedUiReviewRun, type UiReviewSnapshot } from "./ui-review.js";
import { mergeIntake, statsItem, type IntakeItem, type IntakeQueue } from "./intake.js";
import { classify, evaluateRisk, judgeDiff, revisePlan, reviewSplit, sameTopic, type Plan, type ReviewKind, type ReviewSplit, type RiskEvaluationPlan, type RiskVerdict, type UiReviewBatch } from "./policy.js";
import { deployPrompt, fixPrompt, reworkPrompt, revertPrompt, uiPreviewPrompt, uiAcceptancePrompt, type FixMode } from "./prompt.js";
import { laneOf, redlineFiles, redlineText, stricter, LANE_LABEL, type LaneVerdict } from "./autonomy.js";
import type { UsageRecord } from "@pi-agent/runtime-sessions";
import { SessionUsage } from "./session-usage.js";
import { PREVIEW_CALL_LIMIT, isSessionTask, addToLedger, budgetLine, budgetStatus, normalizeBudget, QUOTA_RESERVE_MARK, type BudgetSettings, type BudgetStatus } from "./budget.js";
import { GUARD_MS, GUARD_MIN_ERRORS, regressionSignals, withGuardReview, type GuardTrace } from "./guard.js";
import { weeklyFastLaneText, buildDailyReport, DAILY_REPORT_HOUR, DAILY_REPORT_MAX_WINDOW_MS, keepReports, reportNotice, rewritePlain, type DailyReport } from "./daily-report.js";
import { classifyFailure, isTransient, KIND_LABEL } from "./failure.js";
import { isNightlyRunFailedInbound, isNightlyTestKey } from "./nightly-tests.js";
import { benefitCrossedThreshold, benefitOf, costTierOf, judgeLoss, LOSS_LABEL, roiOf, roiStale, roiText, ROI_MIN_BENEFIT, ROI_RECHECK_MS, ROI_TOP_INPUT, type CostTier, type RoiEntry } from "./roi.js";
import type { HealDoctor, HealReportRef } from "./doctors.js";
import { OBSERVE_MS, requiresDeployConfirm, RESULT_LABEL, UI_RULING_REASON_LABEL, type UiRuling, type UiRulingReason, type BoardSettings, type Check, type Finding, type TaskRef, type NightlyRegressionStatus, type PendingDigest, type PendingSummary, type UiIssueRecord, type Result, type SelfHealStore, type SkipRecord } from "./store.js";

/** 反向验证的结果：blocks = 测试证明不了修复（旧实现上也通过 / 新实现上失败），不自动上线。 */
export type ReverseGate = { state: "pending" } | { state: "done"; blocks: boolean; summary: string };

/** 预览失败原因给人看：额度类的原始英文提示换成一句人话，并保留重试入口。 */
export function friendlyPreviewFailure(reason: string, quotaFlag?: boolean): string {
  if (classifyFailure(reason, quotaFlag) !== "quota") return reason;
  const resets = /try again at ([^.]+?)\.?$/i.exec(reason)?.[1];
  return `预览所用运行时额度用完了${resets ? `（${resets} 恢复）` : ""}，且没有其他可用运行时；有额度后点「重新生成对比图」`;
}

export const SCHEDULE_HOUR = 3, SCHEDULE_MINUTE = 0;
/** 每晚定时汇总的兜底最晚发出时刻（北京时间）：超过这个点仍有修复或全量测试没收尾，按当前进度先发 1 条，避免漏发。 */
export const DIGEST_DEADLINE_HOUR = 8;
/** 每晚全部测试的重试窗口结束时刻（北京时间 07:00，与 scripts/nightly-regression.mjs 的 WINDOW_END_HOUR 保持一致）。 */
const REGRESSION_WINDOW_END_HOUR = 7;
/** 每晚全部测试当天最多重试次数（与 scripts/nightly-regression.mjs 的 MAX_ATTEMPTS_PER_DAY 保持一致）。 */
const REGRESSION_MAX_ATTEMPTS = 3;
/** 手动夜检 / 白天补跑等待修复收尾的最长兜底时长。 */
const DIGEST_FALLBACK_WAIT_MS = 4 * 3_600_000;
/** 通知里「需要你审核」的落点：跨板块「等你决定」汇总页 */
const PENDING_HREF = "#/settings/selfheal/pending";
/**
 * 一晚最多自动开几个修复会话的旧上限。2026-12-15 起改由每日预算决定（budget.ts 的 sessionsPerDay，默认 6）；
 * 这个常量只在没有预算信息时兜底，页面上的「每晚名额」显示预算剩余。
 */
export const MAX_AUTO_FIX_PER_RUN = 2;
/** 提交后被退回返工（补测试 / 反向验证没证明）最多几次；再不行就放下这次修复（分支保留）。 */
export const MAX_REWORKS = 1;
/** 一晚最多接着处理几条排队 / 旧积压（预算另外卡钱和会话数）。 */
export const CARRY_OVER_MAX = 20;
/** 文档类经验升级每晚最多自动开几个起草会话（不占上面的修复名额；多出来的照常等人批准）。 */
export const MAX_AUTO_DOC_PROMOTE_PER_RUN = 1;
/** 文档类升级的会话只许改这些：研发入口、文档目录、各处的 Markdown。 */
export const isDocPath = (path: string): boolean => /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/.test(path) || path.startsWith("docs/") || /\.md$/.test(path);
/** 每周几（北京时间，1 = 周一）发一条「待你决定」汇总；等了多少天算久。 */
export const WEEKLY_DECISION_DAY = 1;
export const STALE_DECISION_DAYS = 7;
const PROPOSAL_WAITING = "经验升级提议：同类问题反复出现，建议升级成规则 / 测试 / 文档 / 工具流程改造，请审核（不会自动修改）";
/** 同一个问题连续自动修复失败几次后不再自动重试，交给人。 */
export const MAX_FAILED_ATTEMPTS = 2;
/** 额度 / 服务暂时不可用的连续次数上限：每晚重试一次，连着五晚都起不来才交给人（不占上面的名额） */
export const MAX_TRANSIENT_FAILURES = 5;
/** 修复会话超过这么久还没有结果，记为处理失败。 */
export const FIX_TIMEOUT_MS = 6 * 3_600_000;
/** 会话被中断（额度耗尽等）后等它自动续跑的最长时间：周额度要等到下一个重置点，不能按 6 小时算失败。 */
export const INTERRUPT_WAIT_MS = 8 * 24 * 3_600_000;
/** 误记成「不需要改动」的结论，会话后来才出提交时，对账还会回头看多久。 */
export const LATE_COMMIT_WINDOW_MS = 14 * 24 * 3_600_000;
/** 修复会话任务的标签：「按改动判定」的会话提交后要先核对 diff，通过才改成「自动部署」。 */
export const GATED_LABEL = "修复会话（按实际改动判定能否自动上线）";
export const DEPLOYING_LABEL = "修复会话（改动检查通过，自动部署）";
/**
 * 修复已经提交、在等人确认部署的结论：账上跟着一个真实的、没上线的提交。
 * 夜检的分析账 / 合并同类 / 复评都不能再碰它——否则提交还在分支上，账上却被改成「收益太小」或并进别的结论，修复就看不见了。
 */
/** 这条结论从什么时候开始等人：最后一段连续「待你决定」里最早的那条历史（每周汇总和「等你决定」页同一个口径）。 */
export const waitingSince = (f: Finding): string => { let at = f.updatedAt; for (let i = f.history.length - 1; i >= 0 && f.history[i]!.result === "awaiting-human"; i--) at = f.history[i]!.at; return at; };
export const awaitingDeploy = (f: Finding): boolean =>
  f.result === "awaiting-human" && /等你确认部署|没有成功上线/.test(f.resultReason) && f.tasks.some((t) => t.type === "commit");
/** 排到下一轮自动接着处理的（名额 / 预算用完、评审模型暂不可用）：不是等人决定。 */
export const isQueued = (f: Finding): boolean => f.result === "awaiting-human" && f.resultReason.startsWith(QUEUE_PREFIX);
/**
 * 真正需要人决定的（2026-12-15 起的自治口径）：待人审核里去掉「排到下一轮」的；
 * 处理失败只有安全红线的才算（其余的失败平台会自己重试或放下，不等人）。
 */
/** 只批准修复的界面任务也必须看图。单独确认部署、已交人处理的失败不再自动接续。 */
export const aiDeciding = (f: Finding): boolean =>
  f.source === "ui" && awaitingDeploy(f) && !requiresDeployConfirm(f) && f.autonomy?.lane !== "redline"
  && f.autonomy?.acceptance !== "no" && !f.autonomy?.autoDeployed && !/没有成功上线|超出.*范围/.test(f.resultReason)
  && (!!f.autonomy?.approvedBy || f.tasks.some(t => t.type === "notice" && t.label === "你批准修复"));
export const needsHuman = (f: Finding): boolean => !f.parentId && ((f.result === "awaiting-human" && !isQueued(f) && !aiDeciding(f)) || (f.result === "failed" && f.autonomy?.lane === "redline"));
/** 等你决定的积压：真正等人的 + 正在补对比图的母条（首页计数与「等你决定」页同一口径）。 */
const inBacklog = (f: Finding): boolean => needsHuman(f) || (!f.parentId && f.uiPreview?.status === "generating");
/** 并入母条的子项在页面上的样子：标题、结果，加上「哪天的、为什么收起来」（界面方案过期的旧卡靠它列在新卡下面）。 */
export const childView = (x: Finding): { id: string; title: string; key: string; result: Result; updatedAt: string; createdAt: string; resultReason: string; brief?: string } => {
  const issues = x.source === "ui" ? x.uiIssues ?? [] : [];
  return {
    id: x.id, title: x.title, key: x.key, result: x.result, updatedAt: x.updatedAt, createdAt: x.createdAt, resultReason: x.resultReason,
    ...(issues.length ? { brief: `${issues[0]!.element}${issues.length > 1 ? ` 等 ${issues.length} 处` : ""}` } : {})
  };
};
/** 等你决定的事按「你要做的动作」分三类：确认部署 / 批准修复 / 界面方案（按页面数，一页一张卡）。 */
export const backlogGroupsOf = (list: Finding[]): { deploy: number; fix: number; uiPages: number } => {
  const deploy = list.filter(awaitingDeploy);
  const ui = list.filter((f) => f.source === "ui" && !awaitingDeploy(f));
  return { deploy: deploy.length, fix: list.length - deploy.length - ui.length, uiPages: new Set(ui.map((f) => f.uiContext?.route ?? f.id)).size };
};
/**
 * 同一批积压按六层分（首页「现在怎么样」每层的待决定数）。单位与三类分组一致：
 * 界面方案按页面算、其余按条算，所以各层相加等于头条的件数（deploy + fix + uiPages）。
 */
export const backlogLayersOf = (list: Finding[]): Record<string, number> => {
  const out: Record<string, number> = {};
  const uiPages = new Set<string>();
  for (const f of list) {
    if (f.source === "ui" && !awaitingDeploy(f)) { uiPages.add(f.uiContext?.route ?? f.id); continue; }
    const layer = layerOfSource(f.source);
    out[layer] = (out[layer] ?? 0) + 1;
  }
  if (uiPages.size) out.ui = (out.ui ?? 0) + uiPages.size;
  return out;
};
/** 部署中：人点了「确认部署」（或改动核对通过自动部署）后，修复会话在跑部署，结论还停在 fixing。 */
export const deployingOf = (f: Finding): boolean => {
  if (f.result !== "fixing") return false;
  const task = [...f.tasks].reverse().find((t) => t.type === "session");
  return !!task && task.label === DEPLOYING_LABEL;
};
/** 页面进度条的四步（与守候进程的真实阶段一一对应：登记 → 检查与准备 → 等空闲 → 切换上线）。 */
export const DEPLOY_STEPS = ["排队", "过门禁", "等空闲", "上线"] as const;
/** 部署队列里一个请求的只读视图（deploy-queue 的 DeployRequestView 子集，测试可直接构造）。 */
export interface DeployRequestLike {
  id: string; sha?: string; requestedAt?: string; startedAt?: string;
  progress?: { phase: string; since?: string; detail?: string };
  wait?: { short?: string; detail?: string };
}
export interface DeployView { step: number; steps: readonly string[]; label: string; detail: string; since?: string; sha?: string; failed?: boolean }
/** 请求 → 进度条第几步。没有请求（刚发给会话、还没登记）算排队。 */
export function deployViewOf(req: DeployRequestLike | undefined): DeployView {
  const base = { steps: DEPLOY_STEPS };
  if (!req) return { ...base, step: 0, label: "正在发起", detail: "已让修复会话去部署，等它登记部署请求。" };
  const sha = req.sha ? { sha: req.sha } : {};
  const phase = req.progress?.phase;
  const since = req.progress?.since ?? req.startedAt ?? req.requestedAt;
  const at = since ? { since } : {};
  if (!req.startedAt || !phase) return { ...base, ...sha, ...at, step: 0, label: "排队中", detail: req.wait?.detail || req.wait?.short || "已排队，等前面的部署或平台空闲。" };
  if (phase === "preparing") return { ...base, ...sha, ...at, step: 1, label: "过门禁", detail: req.progress?.detail || "正在检查与准备候选版本，当前线上服务继续运行。" };
  if (phase === "idle" || phase === "waiting") return { ...base, ...sha, ...at, step: 2, label: "等空闲", detail: req.progress?.detail || "检查已完成，正在等平台空闲再切换。" };
  if (phase === "switching") return { ...base, ...sha, ...at, step: 3, label: "上线中", detail: req.progress?.detail || "正在切换服务并核对新版本是否就绪。" };
  if (phase === "ready") return { ...base, ...sha, ...at, step: 4, label: "已上线", detail: req.progress?.detail || "新版本已上线并通过就绪检查。" };
  return { ...base, ...sha, ...at, step: 1, label: "没有上线", detail: req.progress?.detail || "本次发布未完成，请查看部署结果。", failed: true };
}
/** 让会话部署的请求记在任务卡里（带时间）：既是幂等键的序号，也让对账知道「刚发出去，会话还没开始跑」。 */
const DEPLOY_NOTICE = "让会话部署";
const deployNotices = (f: Finding) => f.tasks.filter((t) => t.type === "notice" && t.label.startsWith(DEPLOY_NOTICE));
const DEPLOY_GRACE_MS = 2 * 60_000;
/** 部署失败后平台自动补救几次（把原因回给修复会话，让它修好或重新登记）；用完才交给人。 */
export const MAX_DEPLOY_RETRIES = 2;
const DEPLOY_RETRY_NOTICE = "部署失败自动补救";
/** 对比图没生成出来后自动补做几次（带上失败原因另开一个预览会话，每条结论一共 1 次）；用完才显示「待补」交给人。 */
export const MAX_PREVIEW_AUTO_RETRIES = 1;
/** 等你看的界面方案超过几个页面就暂停出新方案（看到这个数以内自动恢复）。 */
export const UI_PENDING_PAUSE = 5;
/** 同页出新方案时，把多少天内还没处理的问题带进新卡；更早的旧方案直接过期。 */
export const UI_MERGE_DAYS = 7;
/** 一张界面卡最多带几处问题（再多，修复会话一次改不好，人也没法一次看完）。 */
export const UI_CARD_MAX_ISSUES = 6;
const UI_MERGED_REASON = "已并入同页的新方案（问题已带进新卡）";
const UI_EXPIRED_REASON = "已过期：同页已有更新的方案，这条的对比图对不上现在的页面";
/** 「修复效果」统计多少天内上线的修复。 */
export const FIX_EFFECT_DAYS = 14;
/** 部署记录显示成功后，等 main 跟上的时间：这段时间里「提交还不在 main」不算没上线。 */
const DEPLOY_SETTLE_MS = 10 * 60_000;
/** 修复上线后这么久之内的报错不算复发：切换瞬间的在途请求、还没刷新的旧页面都会再报一会儿。 */
export const OBSERVE_GRACE_MS = 30 * 60_000;
/** 部署历史里一条已结束的部署（deploy-history 的 DeployHistoryEntry 子集，测试可直接构造）。 */
export interface DeployOutcomeLike { atMs: number; ok: boolean; outcome: string; note?: string; sha?: string; failureStep?: string; failureTail?: string; failureDeterministic?: boolean }
/** 部署失败的原因写成人话：有失败步骤时带步骤、确定性标记和输出尾部首行；否则备注里有具体原因就用备注，再按退出码 / 状态说明。 */
export function deployFailureText(d: DeployOutcomeLike): string {
  const note = (d.note ?? "").trim();
  const step = (d.failureStep ?? "").trim();
  if (step) {
    const code = /^failed:(\d+)$/.exec(d.outcome)?.[1];
    const why = note && !/^[\w./-]+:(moved|contained|unchanged|checked-out|diverged|failed)\b/.test(note) ? clip(note, 60) : code ? `退出码 ${code}` : d.outcome;
    const det = d.failureDeterministic ? "；确定性失败：同一候选、同一基线和失败步骤再次失败，不再自动重试" : "";
    const tail = clip((d.failureTail ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "", 60);
    return clip(`失败步骤：${step}（${why}）${det}${tail ? `；输出：${tail}` : ""}`, 160);
  }
  if (note && !/^[\w./-]+:(moved|contained|unchanged|checked-out|diverged|failed)\b/.test(note)) return clip(note, 160);
  const code = /^failed:(\d+)$/.exec(d.outcome)?.[1];
  if (code) return `部署前检查没过（退出码 ${code}）`;
  return ({ cancelled: "部署请求被取消", expired: "部署请求过期", rejected: "部署请求被拒绝" } as Record<string, string>)[d.outcome] ?? `部署没有完成（${d.outcome}）`;
}
/** 被夜检误收走、但修复提交其实还在等上线的结论，对账时可以救回来的原因（人点的「不修复」不在内）。 */
const RESTORABLE_REASON = /^(修复会话核实后判断不需要改动|收益太小|已并入)/;
const NO_CHANGE_REASON = "修复会话核实后判断不需要改动（没有提交）";
/** 一轮夜检超过这么久还没结束就记失败，释放运行标记（否则之后每轮都被「还在跑」顶掉）。 */
export const RUN_TIMEOUT_MS = 60 * 60_000;
/** 一轮失败后多久自动重试一次（只重试一次，再失败就交给人）。 */
export const RUN_RETRY_DELAY_MS = 30 * 60_000;
/** 待处理判定的缓存时间：页面每次刷新都重算链路候选太重。 */
const PENDING_TTL_MS = 60_000;
const HOUR_MS = 3_600_000;

/** 排队等下一轮的原因前缀：这些不是「等人决定」，下一轮夜检要自动接上（名额用满 / 没排上分析）。 */
export const QUEUE_PREFIX = "排队等下一轮：";
/** 放下这次自动修复的原因前缀（分支保留；次数翻倍、满 14 天或复发会再评）。 */
export const ABANDON_PREFIX = "放下这次自动修复：";
/** 效果观察自动修满次数后按约定交人的说法开头（effect-watch.ts 的 askHuman）：旧积压重处理时不动它。 */
const WATCH_ASK_HUMAN = "效果观察自动修了";
/** 自动撤回会话的任务标签（带「自动部署」：对账按部署中处理）。 */
export const REVERT_LABEL = "撤回会话（自动部署）";
/** 一轮里给新候选取「判收益」的预算（已有分析账的直接参与排序，不占名额）。 */
interface RunBudget { analyses: number }
/** 需要开会话的请求：先收集，等全部算完 ROI 再按名额排名分配。 */
interface LaunchRequest { finding: Finding; plan: Plan; mode: FixMode; why: string; check: Check; /** 文档类经验升级：不参与 ROI 排名，每晚名额另算 */ lane?: "doc-promote" }
/** 一次 AI 评审的结果：go 放行；noQuota 是评审模型都不可用（不是不认可，排到下一轮）。 */
interface ReviewOutcome { go: boolean; noQuota: boolean; summary: string; verdict: RiskVerdict }
/** 评审（含全票反对后改一版再评）的最终走向；plan 是最后一次评审用的方案（改过就是新版）。money = 改方案前预算用完。 */
interface ReviseReview { outcome: ReviewSplit | "noQuota" | "money"; plan: Plan; summary: string; revised: boolean }
/** 有赞有反（真有分歧）才交人的说法 */
const SPLIT_TEXT = "几个 AI 意见不一致（有认可也有不认可）";
/** 全票反对、改了一版还不过：放下的说法 */
const REJECTED_TEXT = "几个 AI 评审都没认可，按评审意见改了一版方案再评还是没通过";

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
/** 等人决定的排在前面（1），已经处理完的排后面（0）。 */
const rankWaiting = (f: Finding) => (f.result === "awaiting-human" || f.result === "failed" ? 1 : 0);

/** 一轮里每一层的体检结果：检测多少条、几条结论、各自落到什么状态。 */
export interface RoundLayerStat {
  id: string;
  name: string;
  /** 这一层本轮检出的条数：报错层=覆盖的报错条数；缓存 / flaky 层=告警条数；其余层本轮没有条目，照实是 0 */
  scanned: number;
  /** 本轮该层的结论条数（不含并进来的同类子项） */
  findings: number;
  fixed: number;
  noFix: number;
  awaiting: number;
  failed: number;
  fixing: number;
  evaluating: number;
}

/** 每日体检的一行（一轮夜检 = 一个 runId，多个板块的 check 属于同一轮）。 */
export interface SelfHealRound {
  runId: string;
  trigger: RunTrigger;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  status: "running" | "ok" | "failed";
  /** 检测条数 = 各层之和（报错 + 缓存告警 + flaky），页面只显示这一个总数 */
  scanned: number;
  findings: number;
  fixed: number;
  noFix: number;
  awaiting: number;
  failed: number;
  fixing: number;
  evaluating: number;
  layers: RoundLayerStat[];
  boardIds: string[];
  /** 这一轮的结论里，每晚全部测试连红的文件有几个（页面在当晚那一行写出来） */
  nightlyRed: number;
  note: string;
}

/** 一轮的聚合：只读 checks + findings，不另存一份统计（老数据也能算出来）。 */
function roundOf(runId: string, checks: Check[], findings: Map<string, Finding>, uiRun?: NormalizedUiReviewRun | null): SelfHealRound {
  const startedAt = checks.reduce((a, c) => (!a || c.startedAt < a ? c.startedAt : a), "");
  const finishedAt = checks.every((c) => !!c.finishedAt) ? checks.reduce((a, c) => (c.finishedAt! > a ? c.finishedAt! : a), "") : null;
  const items = [...new Set(checks.flatMap((c) => c.findingIds))].map((id) => findings.get(id)).filter((f): f is Finding => !!f && !f.parentId);
  const count = (list: Finding[], result: Result) => list.filter((f) => f.result === result).length;
  const errors = checks.reduce((n, c) => n + (c.scanned || 0), 0);
  const uiScanned = checks.reduce((n, c) => n + (c.uiScanned || 0), 0) || uiRun?.scanned || 0;
  const layers = SELF_HEAL_LAYERS.map((l): RoundLayerStat => {
    const mine = items.filter((f) => layerOfSource(f.source) === l.id);
    // 报错层看「覆盖多少条报错」，UI 层看「实际核对几页」，缓存 / flaky 层看「有几条告警」；其余两层本轮没有条目
    const scanned = l.id === "error" ? errors : l.id === "ui" ? Math.max(uiScanned, mine.length) : mine.length;
    return {
      id: l.id, name: l.name, scanned, findings: mine.length,
      fixed: count(mine, "fixed"), noFix: count(mine, "no-fix"), awaiting: count(mine, "awaiting-human"),
      failed: count(mine, "failed"), fixing: count(mine, "fixing"), evaluating: count(mine, "evaluating")
    };
  });
  const failedBoard = checks.filter((c) => c.status === "failed");
  const status: SelfHealRound["status"] = checks.some((c) => c.status === "running") ? "running" : failedBoard.length === checks.length ? "failed" : "ok";
  return {
    runId, trigger: checks[0]?.trigger ?? "schedule", startedAt, finishedAt,
    durationMs: finishedAt ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)) : null,
    status,
    scanned: layers.reduce((n, l) => n + l.scanned, 0), findings: items.length,
    fixed: count(items, "fixed"), noFix: count(items, "no-fix"), awaiting: count(items, "awaiting-human"),
    failed: count(items, "failed"), fixing: count(items, "fixing"), evaluating: count(items, "evaluating"),
    layers, boardIds: checks.map((c) => c.board),
    nightlyRed: items.filter((f) => isNightlyTestKey(f.key)).length,
    note: failedBoard.length ? failedBoard[0]!.summary : ""
  };
}
const roiTally = (c: Check) => (c.roi ??= { judged: 0, fresh: 0, worthDoing: 0, dropped: 0, deferred: 0 });

export type RunTrigger = "schedule" | "catch-up" | "manual" | "metric";

/** 一轮夜检的结果：失败也要回到调用方，调度器才知道要不要重试。 */
export interface RunOutcome { id: string; status: "ok" | "failed"; reason?: string }
/** 开跑 / 跳过（跳过一律带原因，且已经记进 state.skips）。 */
export type StartResult = { id: string; done: Promise<RunOutcome> } | { skipped: "already-running" | "nothing-pending"; detail: string; pending?: PendingSummary };

/** 链路分诊的一条 finding（diagnostics/findings.ts 的子集）。 */
export interface TraceFinding extends GuardTrace {
  id: string; component?: string; errorType?: string; summary?: string; noteId?: string;
  triage?: Triage;
}

export interface LaunchInput { findingId: string; purpose?: "ui-preview" | "ui-acceptance" | "revert"; /** 订阅额度用到这个百分比就不开（给用户自己留着，见 budget.ts） */ quotaCeilingPct?: number; /** 这条结论第几次开修复会话（幂等键要带上，否则重开会撞上一次的键） */ attempt?: number; board: BoardId; title: string; prompt: string; noteId?: string; /** 本次不要再用的运行时（上一个会话因额度/服务问题没跑完） */ excludeRuntimes?: string[] }
/** 合并同类结论的结果（原来的条目沉为子项，只留一条等人决定）。 */
export interface MergeSummary { groups: Array<{ board: BoardId; key: string; title: string; rootId: string; count: number }>; absorbed: number }
export interface SessionOutcome {
  runtime?: string;
  model?: string;
  effort?: string;
  requestedModel?: string;
  /** 会话还在跑（含排队中） */
  active: boolean;
  /** 修复分支上有没有提交（相对创建时的 base） */
  commits: boolean;
  /** 分支最新提交是否已进 main */
  merged: boolean;
  head?: string;
  worktreeHead?: string;
  baseCommit?: string;
  /** 分支相对创建时 base 改了哪些文件（按实际改动判定能否自动上线用） */
  files?: string[];
  /** 对比实际提交内容后确认入口页仅改了静态资源版本号。 */
  assetVersionOnly?: boolean;
  lastTurn?: "completed" | "failed" | "cancelled" | string;
  /** 最后一轮是不是因额度 / 限流中断（runtime 已确认） */
  quotaFailure?: boolean;
  /** 最后一轮的失败原因（runtime 给的文字，用来分辨额度 / 服务问题和代码问题） */
  failureReason?: string;
  /** 会话正常结束但主动报告预览失败；即使 worktree 回收也保留可读原因。 */
  previewFailureReason?: string;
  /** 分支已不在（会话归档后被清理），无法核实 */
  gone?: boolean;
}

/** 门禁自动隔离的状态块（页面只读显示，不进处置队列）。 */
export interface FlakyStatus {
  quarantined: Array<{ file: string; expiresAt: string; since: string; count?: number; runs: number; red: number }>;
  released: Array<{ file: string; at: string; reason: string; suspectedRegression?: boolean }>;
  redList?: Array<{ file: string; since: number; live?: string; owner?: string; tests?: string[]; overdue: boolean }>;
  threshold: number;
  windowDays: number;
  max: number;
  ttlDays: number;
}

/** 一轮夜检的运行上下文：看门狗和定时逻辑都要能拿到同一份检查集合。 */
interface RunContext { id: string; trigger: RunTrigger; checks: Map<BoardId, Check>; timedOut: boolean }

export interface SelfHealDeps {
  store: SelfHealStore;
  errorStats: Pick<ErrorStatsService, "start" | "store" | "pendingPreview">;
  traceFindings: () => TraceFinding[];
  port?: ModelInvocationPort | undefined;
  /** 多模型风险评估席位解析：按评审场景选方案，原策略主评用 Pi，复审按 antigravity > codex 选择 */
  riskReviewers?: (kind: ReviewKind, images?: boolean) => Promise<RiskEvaluationPlan>;
  /** 各来源投递的结论候选（错误统计 / 链路分诊在夜检里同步投递） */
  intake?: IntakeQueue;
  /** 缓存监控的未关闭告警（自愈发问） */
  cacheAlerts?: (now: Date) => IntakeItem[];
  /** 第 1 层「主机进程自愈」：主进程守护（com.pi-agent.web）+ 硬盘容量守护快照与巡检 */
  hostGuard?: Pick<HostGuardService, "snapshot" | "check" | "scanDiskCleanup" | "applyDiskCleanup">;
  /** 效果观察（effect-watch.ts）：登记 / 列表 / 关闭，日报里「效果观察」一节；判定与转任务随指标巡检（metrics.collect）走 */
  watches?: EffectWatchService;
  /** 第 5 层「指标自愈」：CI 部署（近 20 次）、会话缓存（近 5 次）、连接线路与外部写入（近 1 小时）的指标快照、候选与冷却 */
  metrics?: {
    snapshot: () => MetricSelfHealSnapshot;
    snapshotWithItems?: () => { snapshot: MetricSelfHealSnapshot; items: IntakeItem[] };
    collect: (opts?: { persist?: boolean }) => { items: IntakeItem[] };
    readBundle?: (alertId: string) => MetricAlertBundle | null;
    canTrigger?: (metricKey: string) => boolean;
    cooldownRemainingMs?: (metricKey: string) => number;
    markTriggered?: (metricKey: string) => void;
  };
  /** 服务端事件流的采集（MCP/skill、开源发布、远程访问、统计四个板块 + 主机进程层）：候选 + 各板块扫到的事件条数 */
  serverSignals?: () => { items: IntakeItem[]; scanned: Partial<Record<BoardId, number>> };
  /** 第 2 层「UI 自愈」：高访问量页面升级了界面 → 按设计原则核对增量，不合规出新方案（docs/requirements/self-heal「UI 自愈」） */
  uiReview?: {
    /** 有界面升级待核对的页数：只读 git，不调模型 */
    pending: () => number;
    /** 核对并产出方案候选；限额与基线都在里面 */
    collect: (opts: { settings: BoardSettings | undefined; runId?: string; rulings?: readonly UiRuling[]; onRulingHits?: (ids: string[]) => void }) => Promise<{ items: IntakeItem[]; scanned: number; costUsd: number; note: string }>;
    /** 只读快照：当前限额、待查排队与最近巡检明细 */
    snapshot?: () => UiReviewSnapshot;
    /** 查某一轮夜检对应的 UI 巡检明细 */
    forRun?: (runId: string, startedAt: string, finishedAt: string | null) => NormalizedUiReviewRun | null;
  };
  /** 门禁 flaky：状态块 + 需要修的候选（同一文件 14 天内被隔离 ≥2 次） */
  flaky?: () => { status: FlakyStatus; items: IntakeItem[] };
  /** 链路分诊的待处理候选数（水位之后的新证据包，只读） */
  triagePending?: () => Promise<number>;
  /** 测试注入：直接给定待处理判定 */
  pending?: () => Promise<PendingSummary>;
  /** 迁移旧待办：读旧数据（错误统计 / 链路结论 / 缓存告警 / debug 待办 id） */
  legacyDebug?: () => Promise<{ stats: LegacyStat[]; findings: LegacyFinding[]; cache?: LegacyCacheAlert[]; noteIds: string[] }>;
  /** 迁移时删除「平台 / debug」待办（ConsoleService） */
  deleteNotes?: (ids: string[]) => number;
  /** 迁移前的 JSON 备份：给定名字，返回备份目录里的路径 */
  backup?: (name: string) => string | undefined;
  launchFix: (input: LaunchInput) => Promise<{ sessionId: string; runtime?: string; model?: string; requestedModel?: string; effort?: string }>;
  recoveredDeploy?: (id: string) => string | undefined;
  resumeDeploy?: (id: string, files: string[], opts: { by: "auto" | "human"; head?: string; uiReviewed?: boolean; quotaCeilingPct: number }) => Promise<{ sessionId: string }>;
  inspectSession: (sessionId: string, options?: { fresh?: boolean }) => SessionOutcome | undefined;
  /** 回收不再需要 worktree 的自愈内部会话（归档并清理 worktree，聊天记录保留）。 */
  runtimeUsage?: () => Record<string, UsageRecord[]>;
  cancelResume?: (sessionId: string) => void;
  interruptSession?: (sessionId: string) => Promise<void>;
  activeSessions?: () => Set<string>;
  archiveSession?: (sessionId: string) => Promise<void>;
  readUiPreview?: (finding: Finding) => Pick<UiPreview, "summary" | "fixture" | "comparisons">;
  readUiAcceptance?: (finding: Finding) => Pick<UiPreview, "summary" | "fixture" | "comparisons">;
  recoverUiContext?: (finding: Finding) => UiContext | undefined;
  /** 每个会话当前排队 / 部署中的部署请求（修复会话部署时，页面据此画「部署中」进度条）；不给就只显示「部署中」不画步骤 */
  deployRequests?: () => Promise<Map<string, DeployRequestLike>>;
  /** 往修复会话里发一条返工消息（补回归测试 / 反向验证没证明修复）；不给就没有返工这一步 */
  sendToSession?: (sessionId: string, prompt: string, opts: { key: string }) => Promise<void>;
  /** 改动检查通过后，在修复会话里再发一条消息让它部署 */
  requestDeploy?: (sessionId: string, files: string[], opts: { attempt: number; by: "auto" | "human"; head?: string; uiReviewed?: boolean; /** 上一次部署没成功的原因：带上它就是「部署失败后的自动补救」 */ retryReason?: string }) => Promise<void>;
  /** 这个会话最近一次**已结束**的部署（部署历史）：对账时据此判断「部署失败」并拿到原因，不再靠「会话停了且没合入」猜 */
  lastDeploy?: (sessionId: string) => DeployOutcomeLike | undefined;
  /** 每晚全部测试里连红够晚数的测试文件（一文件一条候选，见 nightly-tests.ts）；读不到结果返回空 */
  nightlyTests?: () => IntakeItem[];
  /**
   * 反向验证（docs/requirements/development-harness §P0-2）：平台自己在旧 / 新两棵代码树上跑修复带的测试。
   * 改动核对通过后、让会话部署前调用；pending 时结论留在「修复中」等下一轮对账。不给就不做这一步。
   */
  reverseCheck?: (head: string) => ReverseGate;
  /** href 不传时落在自愈一级页；有人要办的事应传「等你决定」页，别让通知点进去什么都看不到 */
  notify: (n: { id: string; title: string; body: string; at?: string; href?: string }) => void;
  /** 读取每晚全部测试的状态（<guiRoot>/control/nightly-regression.json）；未安装或不存在返回 null */
  nightlyRegression?: () => NightlyRegressionStatus | null;
  maxAutoFix?: number;
  /** 把握高的文档类经验升级自动开会话起草，提交后按改动范围核对。传 false 关掉后等人批准。 */
  autoDocPromote?: boolean;
  /** 一轮夜检的总时长上限（看门狗） */
  runTimeoutMs?: number;
  now?: () => Date;
  log?: (m: string) => void;
}

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

/** 兼容 ISO 字符串与部署日志本地时间（YYYY-MM-DD HH:mm:ss）的时间解析。 */
function parseFindingTimeMs(raw: string | undefined): number {
  if (!raw) return Number.NaN;
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  return Date.parse(trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T"));
}

export class SelfHealService {
  private running: Promise<unknown> | null = null;
  private reconciling = false;
  /** 真正在跑的那一轮：看门狗超时后 running 会释放，但它还在跑，不能重开一轮 */
  private inflight: Promise<unknown> | null = null;
  private pendingCache: PendingSummary | null = null;
  private pendingInflight: Promise<PendingSummary> | null = null;
  private uiSnapshotCache: { at: number; value: UiReviewSnapshot | null } | null = null;
  private lastMetricsEval: { at: number; items: IntakeItem[] } | null = null;
  private readonly ownedRuns = new Set<string>();
  /** 正在跑的那一轮的检查（还没落盘）：算当天预算时把这一轮已经花的也算上 */
  private liveChecks: Map<BoardId, Check> | null = null;
  private readonly now: () => Date;
  readonly store: SelfHealStore;

  constructor(private readonly deps: SelfHealDeps) {
    this.store = deps.store;
    this.now = deps.now ?? (() => new Date());
    // 候选一投递就记进可重放账：链路候选先把结论置成 fix_proposed / uncertain 再投递，
    // 夜检中途挂掉时内存队列随进程消失，下一轮因为结论已是活跃状态不会再投，账上留着才补得回来
    deps.intake?.onSubmit((items) => this.store.stashReplay(items));
  }

  isRunning(): boolean { return this.running !== null; }
  /** 这一轮联合分析是自愈发起的：错误统计自己的完成通知不再重复发。 */
  ownsRun(errorStatsRunId: string): boolean { return this.ownedRuns.has(errorStatsRunId); }
  lastRunAt(): number { this.store.refresh(); return Date.parse(this.store.state.lastRunAt ?? "") || 0; }

  /* ------------------------------ 触发与闸门 ------------------------------ */

  /** 读内存里的待处理快照（用于 stale-while-revalidate，避免超期后在 HTTP 请求路径同步阻塞）。 */
  peekPending(maxAgeMs = 15 * 60_000): { value: PendingSummary; stale: boolean } | null {
    if (!this.pendingCache) return null;
    const age = this.now().getTime() - Date.parse(this.pendingCache.at);
    if (!Number.isFinite(age) || age > maxAgeMs) return null;
    return { value: this.pendingCache, stale: age >= PENDING_TTL_MS };
  }

  /**
   * 当前有没有「未处理的新增」：新指纹 / 恶化（次数翻倍、新 runtime）/ 非「值得做」满 14 天复评，
   * 加上链路分诊水位之后的候选、未关闭的缓存告警、反复隔离的 flaky。
   * 只读、不调模型；链路候选较重，结果缓存一分钟，并合并并发在途请求。
   */
  async pending(opts: { fresh?: boolean } = {}): Promise<PendingSummary> {
    const now = this.now();
    if (!opts.fresh && this.pendingCache && now.getTime() - Date.parse(this.pendingCache.at) < PENDING_TTL_MS) return this.pendingCache;
    if (this.pendingInflight) return this.pendingInflight;
    const run = (async (): Promise<PendingSummary> => {
      let snapshot: PendingSummary;
      if (this.deps.pending) snapshot = await this.deps.pending();
      else {
        const preview = await this.deps.errorStats.pendingPreview?.(now).catch(() => null) ?? null;
        const triage = await this.triagePending();
        const cache = this.cacheCandidates(now).filter(item => {
          const sup = this.metricSuppression(item, now, { checkCooldown: false });
          if (!sup) return true;
          const queued = sup.code === "awaiting-human" && sup.findingId ? this.store.finding(sup.findingId) : undefined;
          return !!queued && isQueued(queued);
        }).length;
        let metrics = 0;
        try {
          const metricItems = !opts.fresh && this.lastMetricsEval && now.getTime() - this.lastMetricsEval.at < PENDING_TTL_MS
            ? this.lastMetricsEval.items
            : (this.deps.metrics?.collect({ persist: false }).items ?? []);
          metrics = metricItems.filter((i) => !this.metricSuppression(i, now, { checkCooldown: false })).length;
        } catch { metrics = 0; }
        const flaky = this.deps.flaky?.().items.length ?? 0;
        // 每晚全部测试里连红够晚数的文件：只数还没有结论在处理的（否则连红期间每晚都算「有新东西」）
        let tests = 0;
        try { tests = (this.deps.nightlyTests?.() ?? []).filter((i) => !this.deps.store.reusable(i.board, i.key, now) && !this.deps.store.watching(i.board, i.key)).length; } catch { tests = 0; }
        const assess = preview?.assess ?? 0;
        // 服务端事件采集：只数还没有可复用结论的候选；读失败当没有，不能让「待处理」都算不出来
        let server = 0;
        try { server = (this.deps.serverSignals?.().items ?? []).filter((i) => !this.deps.store.reusable(i.board, i.key, now)).length; } catch { server = 0; }
        // 独立进程投递的定时任务候选（每晚全部测试这类）也要算进来，否则只有它的时候会被当成「待处理为空」跳过
        const inbound = this.deps.store.inboundItems().length;
        let ui = 0;
        // 界面方案积压时暂停出新方案：这时「有界面升级待核对」不算待处理，否则每晚都为它白开一轮；
        // 非强制刷新时复用刚算好的 uiSnapshotCache，不重复跑一遍 44 次 git 与 14 天访问统计
        try {
          ui = this.uiPause().paused
            ? 0
            : (!opts.fresh && this.uiSnapshotCache?.value && now.getTime() - this.uiSnapshotCache.at < PENDING_TTL_MS
              ? this.uiSnapshotCache.value.pendingCount
              : this.deps.uiReview?.pending() ?? 0);
        } catch { ui = 0; }
        // 上一轮没处理完的候选（可重放账）也算：否则链路水位已推进、账上还留着时会被当成「待处理为空」跳过
        const replay = this.deps.store.replayItems().length;
        snapshot = { at: now.toISOString(), total: assess + triage + cache + metrics + flaky + tests + server + ui + inbound + replay, triage, assess, cache, ...(metrics ? { metrics } : {}), flaky, ...(tests ? { tests } : {}), inbound, ...(server ? { server } : {}), ...(ui ? { ui } : {}), ...(replay ? { replay } : {}), errorsSinceLastRun: preview?.fresh ?? 0 };
      }
      this.pendingCache = snapshot;
      return snapshot;
    })();
    this.pendingInflight = run;
    try { return await run; }
    finally { if (this.pendingInflight === run) this.pendingInflight = null; }
  }

  private async triagePending(): Promise<number> {
    if (!this.deps.triagePending) return 0;
    try { return await this.deps.triagePending(); }
    catch (e) { this.deps.log?.(`链路待处理数没算出来：${(e as Error).message}`); return 0; }
  }

  /**
   * 开跑或跳过。判据只有一条：待处理集合是不是空的（定时 / 手动一致）。
   * force：手动「仍然重跑」，忽略待处理为空；但上一轮真在跑时不重复开。
   */
  async start(trigger: RunTrigger = "schedule", opts: { force?: boolean } = {}): Promise<StartResult> {
    if (this.running || this.inflight) {
      const detail = this.inflight && !this.running ? "上一轮夜检还没结束（已超时记失败，但进程还在跑）" : "上一轮夜检还在跑";
      this.store.recordSkip({ trigger, reason: "already-running", detail });
      return { skipped: "already-running", detail };
    }
    const snapshot = await this.pending({ fresh: true });
    this.store.setPending(snapshot);
    if (snapshot.total === 0 && !opts.force && !this.carryOver(new Set()).some(isQueued)) {
      const detail = snapshot.errorsSinceLastRun
        ? `距上次检查没有需要重新分析的报错（这段时间出现过 ${snapshot.errorsSinceLastRun} 条，都已处理或还没到重新分析的条件）`
        : "距上次检查没有新增报错";
      this.store.recordSkip({ trigger, reason: "nothing-pending", detail });
      if (trigger !== "manual") this.flushPendingDigest();
      return { skipped: "nothing-pending", detail, pending: snapshot };
    }
    const id = randomUUID().slice(0, 8);
    const ctx: RunContext = { id, trigger, checks: new Map(), timedOut: false };
    this.deps.log?.(`报错夜检开跑（${trigger}）：待处理 ${snapshot.total} 条（分诊 ${snapshot.triage} / 指纹 ${snapshot.assess} / 缓存 ${snapshot.cache}${snapshot.metrics ? ` / 指标 ${snapshot.metrics}` : ""} / flaky ${snapshot.flaky}${snapshot.ui ? ` / 界面升级 ${snapshot.ui}` : ""}${snapshot.inbound ? ` / 定时任务 ${snapshot.inbound}` : ""}${snapshot.replay ? ` / 上轮未处理完 ${snapshot.replay}` : ""}）`);
    const work = this.nightly(id, trigger, ctx);
    this.inflight = work;
    void work.then(() => { if (this.inflight === work) this.inflight = null; }, () => { if (this.inflight === work) this.inflight = null; });
    const timeoutMs = this.deps.runTimeoutMs ?? RUN_TIMEOUT_MS;
    const done = new Promise<RunOutcome>((resolve) => {
      const timer = setTimeout(() => {
        ctx.timedOut = true;
        const reason = `夜检超过 ${Math.round(timeoutMs / 60_000)} 分钟没有结束，已记为失败`;
        this.markTimedOut(ctx, reason);
        resolve({ id, status: "failed", reason });
      }, Math.max(50, timeoutMs));
      timer.unref?.();
      work.then((r) => { clearTimeout(timer); resolve(r); }, (e) => {
        clearTimeout(timer);
        const reason = (e as Error).message || "未知错误";
        this.markTimedOut(ctx, `夜检异常：${reason}`);
        resolve({ id, status: "failed", reason });
      });
    });
    this.running = done.finally(() => { this.running = null; });
    return { id, done };
  }

  async runNightly(trigger: RunTrigger = "schedule", opts: { force?: boolean } = {}): Promise<RunOutcome | { skipped: string; detail?: string }> {
    const r = await this.start(trigger, opts);
    return "skipped" in r ? { skipped: r.skipped, detail: r.detail } : r.done;
  }

  /**
   * 判定一条已判 `no-fix` 的结论是否应当打破复用、重新进入评估：
   * - 人明确决定不修的 14 天内不自动翻案；
   * - 收益太小判不修的：最新频次让收益跨过 ROI_MIN_BENEFIT，或满 14 天/次数翻倍即重评；
   * - 指标类（固定滚动窗口）其他 `no-fix`（如修复会话判不需改动）：至少冷却 24 小时，只有频次翻倍、收益跨门槛或满 14 天才重评。
   */
  private shouldReopenNoFix(f: Finding, item: IntakeItem, now: Date): { reopen: boolean; reason?: string } {
    if (f.result !== "no-fix") return { reopen: false };
    if (f.resultReason.startsWith("你决定不修复") || awaitingDeploy(f)) return { reopen: false };
    // 用结论历史作起点：影响面刷新会更新 updatedAt，不能让冷却被每次采集续期。
    const decidedAt = [...f.history].reverse().find((h) => h.result === "no-fix")?.at ?? f.updatedAt;
    if (now.getTime() - Date.parse(decidedAt) < 24 * 60 * 60_000) return { reopen: false };
    if (benefitCrossedThreshold(f.roi, item.impact, f.resultReason)) {
      return { reopen: true, reason: "冷却结束且收益跨过门槛，重新评估" };
    }
    if (f.roi && roiStale(f.roi, item.impact, now)) {
      return { reopen: true, reason: "冷却结束且满 14 天或次数翻倍，重新评估" };
    }
    return { reopen: false };
  }

  /**
   * 窗口型指标（CI 近 20 次部署）的观察起点：这个指标最近一次「修复已合入 main 并上线」的时间。
   * 窗口里装的多是修复前的失败 / 慢部署，修复刚上线就再判一次必然还是红的，于是每修好一条就又冒出一条。
   * 返回值交给指标服务：只统计这之后的新部署，攒够最小样本数再判定（观察期内不会产生新候选）。没修过的指标返回 undefined。
   */
  metricObservedSince(key: string): number | undefined {
    let latest: number | undefined;
    for (const f of this.store.state.findings) {
      if (f.parentId || f.result !== "fixed") continue;
      const watch = key.startsWith("metric:watch:");
      if (!(f.source === "metric" && f.key === key) && !(watch && f.members?.includes(key))) continue;
      // 反复更新已修复说明不能把同一次上线当作新一轮修复。
      let since = f.updatedAt;
      for (let i = f.history.length - 1; i >= 0 && f.history[i]!.result === "fixed"; i--) since = f.history[i]!.at;
      const at = Date.parse(f.verify?.since ?? since);
      if (Number.isFinite(at) && (latest === undefined || at > latest)) latest = at;
    }
    return latest;
  }

  /** 证据包永久可查，过了复评周期或修复前的旧样本不能单凭时间再立项。 */
  private cacheCandidates(now: Date): IntakeItem[] {
    const items = this.deps.cacheAlerts?.(now) ?? [];
    return items.filter(item => {
      if (!item.impact?.lastSeen) return true;
      const last = Date.parse(item.impact.lastSeen);
      if (!Number.isFinite(last) || now.getTime() - last >= ROI_RECHECK_MS) return false;
      const keys = new Set([item.key, ...(item.members ?? [])]);
      return !this.store.state.findings.some(f => f.source === "cache" && f.result === "fixed" && !f.parentId
        && (keys.has(f.key) || f.members?.includes(item.key)) && !this.evidenceAfterFix(f, item).recurred);
    });
  }

  /** 旧版版本键只用来找回已有结论。新的候选始终以稳定键做冷却和归并。 */
  private reusableFor(item: IntakeItem, now: Date): Finding | undefined {
    return this.store.reusable(item.board, item.key, now, item.source === "cache" ? item.members : undefined);
  }

  /**
   * 评估某条超标指标候选当前是否被抑制（屏蔽 / 处理中 / 待审核 / 近期不修且无新恶化 / 冷却中）。
   * 返回 null 表示允许触发检测；返回 MetricSuppression 时用于跳过触发并在界面标注原因。
   */
  private metricSuppression(item: IntakeItem, now: Date, opts: { checkCooldown?: boolean } = {}): MetricSuppression | null {
    if (this.store.ignoredBy(item.board, [item.key, ...(item.members ?? [])].join(" "), item.title)) {
      return { code: "ignored", label: "已屏蔽", detail: "已加入屏蔽规则，暂不自动触发" };
    }
    const reused = this.reusableFor(item, now);
    if (reused) {
      if (reused.result === "fixing") {
        return { code: "fixing", label: "修复中", detail: "已有修复会话进行中", findingId: reused.id };
      }
      if (reused.result === "evaluating") {
        return { code: "evaluating", label: "评估中", detail: "正在评估风险收益", findingId: reused.id };
      }
      if (reused.result === "awaiting-human") {
        if (awaitingDeploy(reused)) {
          return { code: "awaiting-deploy", label: "待确认部署", detail: "修复已提交，等你确认部署", findingId: reused.id };
        }
        if (reused.resultReason.startsWith(QUEUE_PREFIX)) {
          return { code: "awaiting-human", label: "排队中", detail: "本轮自动修复名额已满，等待下一轮处理", findingId: reused.id };
        }
        return { code: "awaiting-human", label: "待你决定", detail: "已有待审核结论，等你决定", findingId: reused.id };
      }
      if (reused.result === "failed") {
        const blocked = this.retryBlock(reused);
        if (blocked) {
          return { code: "failed-limit", label: "多次失败待决", detail: "自动重试已达上限，需人工介入", findingId: reused.id };
        }
      }
      if (reused.result === "no-fix") {
        if (reused.resultReason.startsWith("你决定不修复")) {
          return { code: "human-no-fix", label: "已决定不修", detail: "你已选择不修复（14 天内不重复触发）", findingId: reused.id };
        }
        const reopen = this.shouldReopenNoFix(reused, item, now);
        if (!reopen.reopen) {
          if (reused.resultReason.startsWith("收益太小")) {
            return { code: "low-benefit", label: "收益不足", detail: "近期已判收益太小，未达复评条件", findingId: reused.id };
          }
          return { code: "no-fix-recent", label: "近期已判不修", detail: "近期已核实不需改动，暂无新增异常", findingId: reused.id };
        }
      }
    }
    if (opts.checkCooldown !== false) {
      if (this.deps.metrics?.cooldownRemainingMs) {
        const remainMs = this.deps.metrics.cooldownRemainingMs(item.key);
        if (remainMs > 0) {
          const mins = Math.max(1, Math.ceil(remainMs / 60_000));
          return {
            code: "cooldown",
            label: "冷却中",
            detail: `30 分钟冷却中（约 ${mins} 分钟后复检）`,
            until: new Date(now.getTime() + remainMs).toISOString(),
            ...(reused ? { findingId: reused.id } : {})
          };
        }
      } else if (this.deps.metrics?.canTrigger && !this.deps.metrics.canTrigger(item.key)) {
        return {
          code: "cooldown",
          label: "冷却中",
          detail: "30 分钟冷却期内，稍后自动复检",
          ...(reused ? { findingId: reused.id } : {})
        };
      }
    }
    return null;
  }

  /**
   * 指标自愈即时触发：只处理越线的 CI 部署、连接线路、外部写入指标与会话缓存告警，不触发耗时的全量错误统计与链路分诊。
   * - 同指标默认 30 分钟冷却，已有活跃结论的不重复触发（force=true 时跳过冷却与复用门禁）；
   * - 近期判 `no-fix` 至少冷却 24 小时，频次翻倍、收益跨门槛或满 14 天后才重评；
   * - 不改写 nightly 的 lastRunAt，避免把凌晨 03:00 兜底夜检顶掉。
   */
  async startMetricCheck(opts: { reason?: string; force?: boolean } = {}): Promise<StartResult> {
    if (this.running || this.inflight) {
      return { skipped: "already-running", detail: "上一轮自愈还在跑，本轮指标检测稍后顺延" };
    }
    const now = this.now();
    let metricItems: IntakeItem[] = [];
    try { metricItems = this.deps.metrics?.collect({ persist: true }).items ?? []; }
    catch (e) { this.deps.log?.(`指标自愈采集失败：${(e as Error).message}`); }
    const cacheItems = this.cacheCandidates(now);
    const candidates = [...metricItems, ...cacheItems];
    const suppressed: Array<{ item: IntakeItem; sup: MetricSuppression }> = [];
    const actionable = candidates.filter((item) => {
      if (this.store.ignoredBy(item.board, [item.key, ...(item.members ?? [])].join(" "), item.title)) {
        suppressed.push({ item, sup: { code: "ignored", label: "已屏蔽", detail: "已加入屏蔽规则，暂不自动触发" } });
        return false;
      }
      if (opts.force) return true;
      const sup = this.metricSuppression(item, now);
      if (sup) {
        suppressed.push({ item, sup });
        return false;
      }
      return true;
    });
    if (!actionable.length) {
      const detail = suppressed.length
        ? `当前 ${suppressed.length} 项超标指标暂不触发：${suppressed.slice(0, 3).map((x) => `${x.item.title.replace(/^指标异常：/, "")}（${x.sup.detail}）`).join("；")}`
        : "当前没有需要即时检测的指标异常";
      return { skipped: "nothing-pending", detail };
    }
    for (const item of actionable) this.deps.metrics?.markTriggered?.(item.key);
    const id = randomUUID().slice(0, 8);
    const ctx: RunContext = { id, trigger: "metric", checks: new Map(), timedOut: false };
    this.deps.log?.(`指标自愈即时触发（${opts.reason ?? "threshold"}）：命中 ${actionable.length} 项（${actionable.map((i) => i.key).join("、")}）`);
    const work = this.runMetricItems(id, actionable, ctx);
    this.inflight = work;
    void work.then(() => { if (this.inflight === work) this.inflight = null; }, () => { if (this.inflight === work) this.inflight = null; });
    const timeoutMs = this.deps.runTimeoutMs ?? RUN_TIMEOUT_MS;
    const done = new Promise<RunOutcome>((resolve) => {
      const timer = setTimeout(() => {
        ctx.timedOut = true;
        const reason = `指标自愈超过 ${Math.round(timeoutMs / 60_000)} 分钟没有结束，已记为失败`;
        this.markTimedOut(ctx, reason);
        resolve({ id, status: "failed", reason });
      }, Math.max(50, timeoutMs));
      timer.unref?.();
      work.then((r) => { clearTimeout(timer); resolve(r); }, (e) => {
        clearTimeout(timer);
        const reason = (e as Error).message || "未知错误";
        this.markTimedOut(ctx, `指标自愈异常：${reason}`);
        resolve({ id, status: "failed", reason });
      });
    });
    this.running = done.finally(() => { this.running = null; });
    return { id, done };
  }

  async runMetricCheck(opts: { reason?: string; force?: boolean } = {}): Promise<RunOutcome | { skipped: string; detail?: string }> {
    const r = await this.startMetricCheck(opts);
    return "skipped" in r ? { skipped: r.skipped, detail: r.detail } : r.done;
  }

  scanDiskCleanup() { return this.deps.hostGuard?.scanDiskCleanup(); }
  applyDiskCleanup(ids: string[]) { return this.deps.hostGuard?.applyDiskCleanup(ids); }

  hostGuardSnapshot(): HostGuardSnapshot | null {
    try { return this.deps.hostGuard?.snapshot() ?? null; }
    catch { return null; }
  }

  async runHostGuardCheck(trigger: "periodic" | "manual" = "periodic"): Promise<HostGuardSnapshot | null> {
    if (!this.deps.hostGuard) return null;
    return this.deps.hostGuard.check(trigger);
  }

  private reportForFinding(id: string): HealReportRef | undefined {
    const ids = new Set([id, ...this.store.state.findings.filter((f) => f.parentId === id).map((f) => f.id)]);
    const c = this.store.state.checks.filter((c) => c.runId && c.runId !== "migrate" && c.findingIds.some((f) => ids.has(f)))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    return c ? { runId: c.runId, focus: `finding:${id}` } : undefined;
  }

  metricsSnapshot(): MetricSelfHealSnapshot | null {
    try {
      if (!this.deps.metrics) return null;
      const now = this.now();
      let snap: MetricSelfHealSnapshot;
      let metricItems: IntakeItem[];
      if (this.deps.metrics.snapshotWithItems) {
        const res = this.deps.metrics.snapshotWithItems();
        snap = res.snapshot;
        metricItems = res.items;
      } else {
        snap = this.deps.metrics.snapshot();
        metricItems = this.deps.metrics.collect?.({ persist: false }).items ?? [];
      }
      this.lastMetricsEval = { at: now.getTime(), items: metricItems };
      const suppressions: Record<string, MetricSuppression> = {};
      for (const item of metricItems) {
        const sup = this.metricSuppression(item, now);
        if (sup) suppressions[item.key] = { ...sup, ...(sup.findingId ? { report: this.reportForFinding(sup.findingId) } : {}) };
      }
      const cacheItems = this.cacheCandidates(now);
      const cacheByRt = new Map<string, Array<MetricSuppression | null>>();
      for (const item of cacheItems) {
        const sup = this.metricSuppression(item, now);
        if (sup) suppressions[item.key] = { ...sup, ...(sup.findingId ? { report: this.reportForFinding(sup.findingId) } : {}) };
        const m = /^cache:([^|]+)\|/.exec(item.key);
        if (m?.[1]) {
          const arr = cacheByRt.get(m[1]) ?? [];
          arr.push(sup);
          cacheByRt.set(m[1], arr);
        }
      }
      for (const [rt, sups] of cacheByRt) {
        if (sups.length && sups.every((s): s is MetricSuppression => !!s)) {
          const sup = sups[0]!;
          suppressions[`metric:cache:${rt}`] = { ...sup, ...(sup.findingId ? { report: this.reportForFinding(sup.findingId) } : {}) };
        }
      }
      return { ...snap, ...(Object.keys(suppressions).length ? { suppressions } : {}) };
    }
    catch { return null; }
  }

  uiReviewSnapshot(): UiReviewSnapshot | null {
    const nowMs = this.now().getTime();
    let value: UiReviewSnapshot | null;
    if (this.uiSnapshotCache && nowMs - this.uiSnapshotCache.at < PENDING_TTL_MS) value = this.uiSnapshotCache.value;
    else {
      try {
        value = this.deps.uiReview?.snapshot?.() ?? null;
        this.uiSnapshotCache = { at: nowMs, value };
      } catch { return null; }
    }
    // 方案挂载放在缓存之后：方案的处理状态（待审 / 已修）随时在变，不能跟着 60 秒缓存走
    if (!value) return value;
    const validRuns = new Set(this.store.state.checks.filter((c) => c.runId !== "migrate").map((c) => c.runId));
    let roundByUiAt: Map<string, string> | null = null;
    const findRoundByUiAt = (reviewAt: string): string | undefined => {
      if (!roundByUiAt) {
        roundByUiAt = new Map<string, string>();
        for (const r of this.rounds(30)) {
          const uiAt = this.uiReviewForRun(r.runId, r.startedAt, r.finishedAt)?.at;
          if (uiAt && !roundByUiAt.has(uiAt)) roundByUiAt.set(uiAt, r.runId);
        }
      }
      return roundByUiAt.get(reviewAt);
    };
    return { ...value, todayTop: { ...value.todayTop, pages: value.todayTop.pages.map((p) => {
      if (p.report && validRuns.has(p.report.runId)) return p;
      const runId = p.reviewAt ? findRoundByUiAt(p.reviewAt) : undefined;
      return { ...p, report: runId ? { runId, focus: `ui:${p.route}` } : undefined };
    }) }, pause: this.uiPause(), rulings: this.store.uiRulings(), latestRun: this.withUiFindings(value.latestRun), recentRuns: value.recentRuns.map((r) => this.withUiFindings(r)!) };
  }

  uiReviewForRun(runId: string, startedAt: string, finishedAt: string | null): NormalizedUiReviewRun | null {
    try { return this.withUiFindings(this.deps.uiReview?.forRun?.(runId, startedAt, finishedAt) ?? null); }
    catch { return null; }
  }

  /** 「已出方案」的行要能点开看方案：按「页面 + 升级到的提交」找到当时落库的那条 UI 结论，整条挂在行上（同一套结论视图）。 */
  private withUiFindings(run: NormalizedUiReviewRun | null): NormalizedUiReviewRun | null {
    if (!run || !run.reviewed.some((e) => e.status === "plan")) return run;
    const all = this.store.state.findings;
    const byId = new Map(all.map((f) => [f.id, f]));
    const children = new Map<string, Finding[]>();
    for (const f of all) if (f.parentId) children.set(f.parentId, [...(children.get(f.parentId) ?? []), f]);
    return {
      ...run,
      reviewed: run.reviewed.map((e) => {
        if (e.status !== "plan") return e;
        const hit = all.find((f) => f.source === "ui" && f.uiContext?.route === e.route && !!e.to && !!f.uiContext.sourceCommit && f.uiContext.sourceCommit.startsWith(e.to));
        // 已并入同类的子项，看母条（母条才是人在页面上决定的那一条）
        const f = hit?.parentId ? byId.get(hit.parentId) ?? hit : hit;
        if (!f) return e;
        return {
          ...e,
          finding: {
            ...f, boardName: boardById(f.board)?.name ?? f.board, deployReady: awaitingDeploy(f),
            children: (children.get(f.id) ?? []).map(childView)
          }
        };
      })
    };
  }

  readMetricBundle(alertId: string): MetricAlertBundle | null {
    try { return this.deps.metrics?.readBundle?.(alertId) ?? null; }
    catch { return null; }
  }

  private async runMetricItems(runId: string, items: IntakeItem[], ctx: RunContext): Promise<RunOutcome> {
    const { store } = this.deps;
    const startedAt = this.now();
    const checks = ctx.checks;
    const before = new Map(store.state.findings.map((f) => [f.id, JSON.stringify([f.result, needsHuman(f), awaitingDeploy(f)])]));
    const checkOf = (board: BoardId): Check => {
      let c = checks.get(board);
      if (!c) {
        c = { id: `${runId}-${board}`, runId, board, trigger: "metric", startedAt: startedAt.toISOString(), status: "running", doctors: [{ stage: "policy", name: "自愈分流引擎", runtime: "rules", status: "ok", startedAt: startedAt.toISOString(), detail: "按来源、去重与冷却规则筛选本轮候选" }], scanned: 0, ignored: 0, summary: "", findingIds: [], costUsd: 0 };
        checks.set(board, c);
      }
      return c;
    };
    let fixesStarted = 0;
    this.liveChecks = checks;
    try {
      const budget: RunBudget = { analyses: ROI_TOP_INPUT };
      const requests: LaunchRequest[] = [];
      let rank = 0;
      for (const item of items) {
        rank++;
        const check = checkOf(item.board);
        const rule = store.ignoredBy(item.board, [item.key, ...(item.members ?? [])].join(" "), item.title);
        if (rule) { check.ignored++; continue; }
        const { finding, launch, created } = await this.handle(item, check, startedAt, budget, rank);
        if (launch) requests.push(launch);
        if (created) check.newItems = (check.newItems ?? 0) + 1; else check.absorbed = (check.absorbed ?? 0) + 1;
        const owner = checkOf(finding.board);
        if (!owner.findingIds.includes(finding.id)) owner.findingIds.push(finding.id);
      }
      const docLaunched = await this.launchDocPromotions(requests, "metric");
      fixesStarted += docLaunched.length;
      const byBudget = this.deps.maxAutoFix === undefined;
      const slots = this.deps.maxAutoFix ?? this.sessionsLeft();
      const ranked = requests.filter((r) => !r.lane)
        .map((r) => ({ r, roi: r.finding.roi?.roi ?? r.finding.roi?.benefit ?? 0 }))
        .sort((a, b) => b.roi - a.roi || (b.r.finding.roi?.benefit ?? 0) - (a.r.finding.roi?.benefit ?? 0) || a.r.finding.id.localeCompare(b.r.finding.id));
      for (const [i, x] of ranked.entries()) {
        if (i >= slots) {
          if (byBudget) { this.deferForBudget(x.r.finding, "sessions", x.r.check); continue; }
          roiTally(x.r.check).deferred++;
          this.store.setResult(x.r.finding, "awaiting-human", `${QUEUE_PREFIX}分析账 ROI ${x.roi} 排在第 ${i + 1} 位，本轮 ${slots} 个自动修复名额已用完，明晚接着排`);
          continue;
        }
        if (await this.launch(x.r.finding, x.r.plan, x.r.mode, x.r.why, "metric")) fixesStarted++;
      }
      const finishedAt = this.now().toISOString();
      for (const c of checks.values()) {
        const findings = c.findingIds.map((id) => store.finding(id)).filter((f): f is Finding => !!f);
        const count = (r: Result) => findings.filter((f) => f.result === r).length;
        const fresh = c.newItems ?? 0, absorbed = c.absorbed ?? 0;
        c.status = "ok";
        c.finishedAt = finishedAt;
        c.summary = [
          `指标自愈即时检测：命中 ${fresh + absorbed} 项（新建 ${fresh} 条结论${absorbed ? `，${absorbed} 条已并入已有结论` : ""}）`,
          findings.length ? `结论结果：已修复 ${count("fixed")}，修复中 ${count("fixing") + count("evaluating")}，待人类审核 ${count("awaiting-human")}，不修复 ${count("no-fix")}，失败 ${count("failed")}` : "",
          c.ignored ? `屏蔽 ${c.ignored} 条` : ""
        ].filter(Boolean).join("；");
      }
      store.mutate((s) => {
        s.checks.push(...checks.values());
        store.prune();
      });
      this.pendingCache = null;
      await this.reconcile();
      this.notifyMetricRun(runId, checks, before);
      this.deps.log?.(`指标自愈即时检测完成（${runId}）：启动修复 ${fixesStarted} 个`);
      return { id: runId, status: "ok" };
    } catch (e) {
      if (ctx.timedOut) return { id: runId, status: "failed", reason: "已超时" };
      const reason = (e as Error).message || "未知错误";
      const at = this.now().toISOString();
      for (const c of checks.values()) { c.status = "failed"; c.finishedAt = at; c.summary = `指标自愈失败：${reason}`; }
      store.mutate((s) => { s.checks.push(...checks.values()); });
      this.deps.notify({ id: `self-heal:metric:${runId}:failed`, title: "指标自愈检测失败", body: reason });
      this.deps.log?.(`指标自愈检测失败：${reason}`);
      return { id: runId, status: "failed", reason };
    } finally { this.liveChecks = null; }
  }

  /** 调度器层的跳过（不在服务、卡住等）也要留痕。 */
  recordSkip(trigger: RunTrigger, reason: SkipRecord["reason"], detail: string): void {
    this.store.recordSkip({ trigger, reason, detail });
  }

  /** 看门狗：把这一轮已建的检查记成失败（还没建就记一条空检查），并发通知。 */
  private markTimedOut(ctx: RunContext, reason: string): void {
    const at = this.now().toISOString();
    const failed = [...ctx.checks.values()];
    if (!failed.length) failed.push({ id: `${ctx.id}-run`, runId: ctx.id, board: "self-heal", trigger: ctx.trigger, startedAt: at, status: "failed", scanned: 0, ignored: 0, summary: reason, findingIds: [], costUsd: 0 });
    for (const c of failed) { c.status = "failed"; c.finishedAt = c.finishedAt ?? at; c.summary = reason; }
    this.store.mutate((s) => { s.checks.push(...failed); });
    this.deps.notify({ id: `self-heal:run:${ctx.id}:timeout`, title: "报错夜检没有跑完", body: reason });
    this.deps.log?.(`报错夜检没有跑完：${reason}`);
  }

  /* ------------------------------ 夜检 ------------------------------ */

  private async nightly(runId: string, trigger: RunTrigger, ctx: RunContext): Promise<RunOutcome> {
    const { store } = this.deps;
    const startedAt = this.now();
    const sinceMs = this.lastRunAt() || startedAt.getTime() - 24 * HOUR_MS;
    const checks = ctx.checks;
    const checkOf = (board: BoardId): Check => {
      let c = checks.get(board);
      if (!c) {
        c = { id: `${runId}-${board}`, runId, board, trigger, startedAt: startedAt.toISOString(), status: "running", doctors: [{ stage: "policy", name: "自愈分流引擎", runtime: "rules", status: "ok", startedAt: startedAt.toISOString(), detail: "按来源、去重与冷却规则筛选本轮候选" }], scanned: 0, ignored: 0, summary: "", findingIds: [], costUsd: 0 };
        checks.set(board, c);
      }
      return c;
    };
    let fixesStarted = 0;
    this.liveChecks = checks;
    try {
      for (const b of BOARDS) if (b.collector) checkOf(b.id);
      // 生产方在联合分析里把候选投递进来；缓存监控和门禁 flaky 由自愈发问
      this.deps.intake?.drain();
      // 错误统计的评估花费也算在自愈的每日预算里：只给它当天剩下的钱
      const analysis = this.deps.errorStats.start(trigger === "metric" ? "manual" : trigger, true, { assessBudgetUsd: this.budget().usd.left });
      if ("skipped" in analysis) throw new Error("上一轮联合分析还在跑，本轮先不重复分析");
      this.ownedRuns.add(analysis.id);
      const run = await analysis.done;
      const analysisNote = run.status === "failed" ? `联合分析没有完整跑完：${run.note ?? "未知原因"}` : "";
      // 定时任务（每晚全部测试）投递的候选：只读不删，本轮成功后才清，失败要能下一轮重来
      const inboundEntries = store.inboundItems();
      // 进程内来源的候选走可重放账：这一轮新投的 + 上一轮没处理完留下的，整轮成功后才划掉
      const replayEntries = store.replayItems();
      const replayKey = (i: IntakeItem) => `${i.source}\u0001${i.board}\u0001${i.key}`;
      const queued = new Map(replayEntries.map((e) => [replayKey(e.item), e.item]));
      for (const d of this.deps.intake?.drain() ?? []) queued.set(replayKey(d), mergeIntake(queued.get(replayKey(d)), d));
      const carried = replayEntries.filter((e) => e.at < startedAt.toISOString());
      if (carried.length) this.deps.log?.(`报错夜检：补投上一轮没处理完的候选 ${carried.length} 条`);
      // 每晚全部测试：按测试文件数连红晚数（去重键不带日期）。文件级候选出来后，脚本每晚投的那条带日期的「全部测试失败」汇总不再单独成结论
      let nightlyTests: IntakeItem[] = [];
      try { nightlyTests = this.deps.nightlyTests?.() ?? []; } catch (e) { this.deps.log?.(`每晚全部测试结果读取失败（本轮跳过）：${(e as Error).message}`); }
      const inboundItems = inboundEntries.filter((e) => !(nightlyTests.length && isNightlyRunFailedInbound(e.taskId, e.item.key))).map((e) => e.item);
      const items: IntakeItem[] = [...queued.values(), ...inboundItems, ...nightlyTests, ...this.cacheCandidates(startedAt)];
      // 指标自愈（CI 部署近 20 次成功率/耗时）：每晚夜检兜底复查一次，防止即时巡检错过
      try {
        const metricOut = this.deps.metrics?.collect({ persist: true });
        if (metricOut?.items.length) items.push(...metricOut.items);
      } catch (e) { this.deps.log?.(`指标自愈采集失败（本轮跳过）：${(e as Error).message}`); }
      const flaky = this.deps.flaky?.();
      if (flaky) items.push(...flaky.items);
      this.countScanned(sinceMs, checkOf);
      // 服务端事件流：读失败只记一笔，不拖垮整轮夜检
      try {
        const signals = this.deps.serverSignals?.();
        if (signals) {
          items.push(...signals.items);
          for (const [board, n] of Object.entries(signals.scanned)) checkOf(board as BoardId).scanned += n ?? 0;
        }
      } catch (e) { this.deps.log?.(`服务端事件采集失败（本轮跳过）：${(e as Error).message}`); }
      // 第 2 层 UI 自愈：高访问量页面升级了界面才核对；失败只记一笔，不拖垮整轮夜检
      try {
        const pause = this.uiPause();
        if (pause.paused) this.deps.log?.(`UI 巡检：等你看的界面方案已有 ${pause.pages} 个页面（超过 ${pause.limit} 个），本轮暂停出新方案`);
        const ui = pause.paused || !this.moneyLeft() ? undefined : await this.deps.uiReview?.collect({ settings: store.boardSettings("design"), runId, rulings: store.uiRulings().filter((r) => r.source !== "polish"), onRulingHits: (ids) => store.hitUiRulings(ids) });
        if (ui) {
          items.push(...ui.items);
          const designCheck = checkOf("design");
          designCheck.uiScanned = (designCheck.uiScanned ?? 0) + ui.scanned;
          designCheck.costUsd = round6(designCheck.costUsd + ui.costUsd);
          this.uiSnapshotCache = null;
          this.deps.log?.(`UI 巡检：${ui.note}`);
        }
      } catch (e) { this.deps.log?.(`UI 巡检失败（本轮跳过）：${(e as Error).message}`); }
      // 同一个去重键（簇键）一轮里可能有多条：原始指纹合并到一条候选上，否则成员会丢
      const groups = new Map<string, IntakeItem>();
      for (const item of items) {
        const dedupe = `${item.board}\u0001${item.key}`;
        const prev = groups.get(dedupe);
        if (!prev) { groups.set(dedupe, item); continue; }
        groups.set(dedupe, {
          ...mergeIntake(item, prev),
          analysis: [...prev.analysis, `同一轮还有同类：${item.title}（${[...(item.members ?? [])].join("、") || item.key}）`]
        });
      }
      // 跨板块同源：一次部署切换的传输层报错不分板块、不分类型，按时间窗聚成一条候选
      const pooled = this.mergeIncidentItems([...groups.values()]);
      // 候选池按次数从高到低：先看影响大的，判收益的预算也只花在次数高的那些上
      const ordered = pooled.sort((a, b) =>
        (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0) || a.board.localeCompare(b.board) || a.key.localeCompare(b.key));
      const budget: RunBudget = { analyses: ROI_TOP_INPUT };
      const requests: LaunchRequest[] = [];
      let rank = 0;
      for (const item of ordered) {
        rank++;
        const check = checkOf(item.board);
        // 屏蔽规则按指纹写的也要能命中合并后的簇键
        const rule = store.ignoredBy(item.board, [item.key, ...(item.members ?? [])].join(" "), item.title);
        if (rule) { check.ignored++; continue; }
        const { finding, launch, created } = await this.handle(item, check, startedAt, budget, rank);
        if (launch) requests.push(launch);
        if (created) check.newItems = (check.newItems ?? 0) + 1; else check.absorbed = (check.absorbed ?? 0) + 1;
        // 跨板块同源时结论落在主板块上，检查记录要跟着结论走，不能挂到候选来的那个板块
        const owner = checkOf(finding.board);
        if (!owner.findingIds.includes(finding.id)) owner.findingIds.push(finding.id);
      }
      // 界面方案一页只留最新一张卡：同页更早的、还没处理的旧方案收到它下面
      const collapsed = this.collapseUiCards();
      if (collapsed) this.deps.log?.(`UI 巡检：同页旧方案收起 ${collapsed} 条（一页只留最新一张）`);
      // 观察期里的结论：上游没再投候选、但平台直接查得到「上线后又出现」的，也记复发重开（不靠上游碰巧再投一次）
      const handled = new Set(ordered.flatMap(i => (i.source === "cache" ? [i.key, ...(i.members ?? [])] : [i.key])
        .map(key => `${i.board}\u0001${key}`)));
      for (const f of [...store.state.findings]) {
        if (f.parentId || f.result !== "fixed" || f.verify?.status !== "observing" || f.source === "ui" || handled.has(`${f.board}\u0001${f.key}`)) continue;
        if (store.ignoredBy(f.board, [f.key, ...(f.members ?? [])].join(" "), f.title)) continue;
        if (this.directLastSeen(f) === undefined || !this.evidenceAfterFix(f).recurred) continue;
        const again: IntakeItem = { board: f.board, source: f.source, key: f.key, title: f.title, ...(requiresDeployConfirm(f) ? { requireDeployConfirm: true } : {}), ...(f.impact ? { impact: f.impact } : {}), verdict: "do", confidence: "high", reason: f.conclusion, plan: this.planOf(f), analysis: [] };
        const check = checkOf(f.board);
        const { finding, launch } = await this.handle(again, check, startedAt, budget, ++rank);
        if (launch) requests.push(launch);
        check.absorbed = (check.absorbed ?? 0) + 1;
        if (!check.findingIds.includes(finding.id)) check.findingIds.push(finding.id);
      }
      // 2026-12-18 规则第一晚：旧规则下「几个 AI 意见不一致」交人的界面方案清掉评审结论，对账时按新规则重评（全票反对先改一版）
      if (!store.state.autonomyMigratedV2At) {
        for (const f of store.state.findings) {
          if (f.source === "ui" && !f.parentId && f.result === "awaiting-human" && f.autonomy?.review === "no" && f.uiPreview?.status === "ready" && !awaitingDeploy(f)) {
            const { review: _old, ...rest } = f.autonomy;
            f.autonomy = rest;
            f.analysis.push("按 2026-12-18 起的规则重新评审这份界面方案（全票反对先按意见改一版，有赞有反才交你）");
          }
        }
      }
      // 排到这一轮的（名额 / 预算用完、评审模型暂不可用）和按新规则重新处理的旧积压：上游不一定再投，平台自己接上
      for (const f of this.carryOver(handled)) {
        const again: IntakeItem = { board: f.board, source: f.source, key: f.key, title: f.title, ...(requiresDeployConfirm(f) ? { requireDeployConfirm: true } : {}), ...(f.impact ? { impact: f.impact } : {}), verdict: f.verdict, confidence: f.confidence, reason: f.conclusion, plan: this.planOf(f), analysis: [],
          ...(f.proposalOnly ? { proposalOnly: true } : {}), ...(f.promoteTo ? { promoteTo: f.promoteTo } : {}) };
        const check = checkOf(f.board);
        f.analysis.push(isQueued(f) ? `接着处理（上次：${clip(f.resultReason, 80)}）` : "按 2026-12-18 起的自治规则重新处理（全票反对先改一版、平台自己的活不交你、红线认得「不」；只把有赞有反的和真碰安全红线的交给你）");
        store.setResult(f, "evaluating", "接着处理");
        const out = await this.dispose(f, again, check, budget, ++rank, true);
        if (out.launch) requests.push(out.launch);
        if (!check.findingIds.includes(f.id)) check.findingIds.push(f.id);
      }
      store.mutate((s) => { s.autonomyMigratedAt ??= this.now().toISOString(); s.autonomyMigratedV2At ??= this.now().toISOString(); });
      // 上游不再投递的旧结论（P3 已知取舍）也要进分析账：否则它们永远没有收益、排不进 ROI 榜，只能靠人一条条读
      await this.assessWaiting(startedAt, budget, checkOf);
      // 名额按分析账的 ROI 从高到低分配：一晚能开几个由当天剩下的会话预算决定（预算之外 maxAutoFix 只给测试用）
      const docLaunched = await this.launchDocPromotions(requests, "nightly");
      const byBudget = this.deps.maxAutoFix === undefined;
      const slots = this.deps.maxAutoFix ?? this.sessionsLeft();
      fixesStarted += docLaunched.length;
      const ranked = requests.filter((r) => !r.lane)
        .map((r) => ({ r, roi: r.finding.roi?.roi ?? r.finding.roi?.benefit ?? 0 }))
        // 复发的排最前：修过一次没修住，比还没修过的更该先处理
        .sort((a, b) => Number(b.r.finding.verify?.status === "recurred") - Number(a.r.finding.verify?.status === "recurred")
          || b.roi - a.roi || (b.r.finding.roi?.benefit ?? 0) - (a.r.finding.roi?.benefit ?? 0) || a.r.finding.id.localeCompare(b.r.finding.id));
      const launchedIds: string[] = [...docLaunched];
      for (const [i, x] of ranked.entries()) {
        if (i >= slots) {
          if (byBudget) { this.deferForBudget(x.r.finding, "sessions", x.r.check); continue; }
          roiTally(x.r.check).deferred++;
          this.store.setResult(x.r.finding, "awaiting-human", `${QUEUE_PREFIX}分析账 ROI ${x.roi} 排在第 ${i + 1} 位，今晚 ${slots} 个自动修复名额已用完，明晚接着排`);
          continue;
        }
        if (await this.launch(x.r.finding, x.r.plan, x.r.mode, x.r.why, "nightly")) { fixesStarted++; launchedIds.push(x.r.finding.id); }
      }
      // 因额度 / 服务暂时不可用起不来的：名额有剩就补开一次（上限更宽，见 failure.ts）
      const retriedIds = await this.retryTransient(Math.max(0, slots - ranked.length), new Set(requests.map((r) => r.finding.id)));
      fixesStarted += retriedIds.length;
      launchedIds.push(...retriedIds);
      const finishedAt = this.now().toISOString();
      for (const c of checks.values()) {
        const findings = c.findingIds.map((id) => store.finding(id)).filter((f): f is Finding => !!f);
        const count = (r: Result) => findings.filter((f) => f.result === r).length;
        // 板块里所有还等着的结论（含往轮积压，不含已并入的同类子项）：一句话里既要说明这一轮，也要说明积压
        const backlog = store.state.findings.filter((f) => f.board === c.board && !f.parentId && (f.result === "awaiting-human" || f.result === "failed" || f.uiPreview?.status === "generating")).length;
        c.status = analysisNote ? "failed" : "ok"; c.finishedAt = finishedAt;
        // 口径：「新增待处理」是本轮真正要分析的，「已知重复」是被已有结论吸收的——
        // 不再把「这段时间出现 N 条报错」写成「检查了 N 条」，那会把旧账说成这一轮的工作量。
        const fresh = c.newItems ?? 0, absorbed = c.absorbed ?? 0;
        const r = c.roi;
        c.summary = [
          fresh || absorbed ? `本轮新增待处理 ${fresh} 条：新建 ${fresh} 条结论${absorbed ? `，${absorbed} 条是已知同类（挂到已有结论）` : ""}` : "本轮没有新增待处理的报错",
          r && (r.judged || r.dropped || r.deferred) ? `分析账：看收益 ${r.judged} 条（新判 ${r.fresh}），值得做 ${r.worthDoing}，收益太小丢掉 ${r.dropped}${r.deferred ? `，排队等下一轮 ${r.deferred}` : ""}` : "",
          findings.length ? `结论结果：已修复 ${count("fixed")}，修复中 ${count("fixing") + count("evaluating")}，待人类审核 ${count("awaiting-human")}，不修复 ${count("no-fix")}，失败 ${count("failed")}` : "",
          c.scanned ? `这段时间该板块共出现 ${c.scanned} 条报错（含已知重复）` : "",
          backlog ? `已有 ${backlog} 条结论等你审核` : "",
          c.ignored ? `屏蔽 ${c.ignored} 条` : "", analysisNote
        ].filter(Boolean).join("；");
      }
      store.mutate((s) => {
        s.checks.push(...checks.values()); s.lastRunAt = startedAt.toISOString(); store.prune();
      });
      store.clearInbound(inboundEntries);
      store.clearReplay(replayEntries);
      this.pendingCache = null; // 跑完了，待处理快照过期
      const merged = this.mergeClusters();
      if (merged.absorbed) this.deps.log?.(`报错夜检：合并同类 ${merged.absorbed} 条（${merged.groups.map((g) => g.key).join("、")}）`);
      const reconciledNotes: Array<{ id: string; text: string }> = [];
      await this.reconcile({ collectNotes: reconciledNotes });
      this.queueNightlyDigest(runId, checks, trigger === "metric" ? "manual" : trigger, launchedIds, reconciledNotes, run.coverageAlerts ?? []);
      this.deps.log?.(`报错夜检（${trigger}）：${[...checks.values()].map((c) => `${c.board} 新增${c.newItems ?? 0}/已知${c.absorbed ?? 0}`).join("，")}`);
      return { id: runId, status: "ok" };
    } catch (e) {
      const message = (e as Error).message;
      const finishedAt = this.now().toISOString();
      for (const c of checks.values()) { c.status = "failed"; c.finishedAt = finishedAt; c.summary = `夜检失败：${clip(message, 200)}`; }
      // 一行检查都没有（开跑就挂了）也要留一条，否则页面看不到这次失败
      if (!checks.size) checks.set("self-heal", { id: `${runId}-run`, runId, board: "self-heal", trigger, startedAt: startedAt.toISOString(), finishedAt, status: "failed", scanned: 0, ignored: 0, summary: `夜检失败：${clip(message, 200)}`, findingIds: [], costUsd: 0 });
      store.mutate((s) => { s.checks.push(...checks.values()); });
      this.pendingCache = null;
      this.deps.notify({ id: `self-heal:run:${runId}`, title: "报错夜检失败", body: clip(message, 300) });
      this.deps.log?.(`报错夜检失败：${message}`);
      return { id: runId, status: "failed", reason: message };
    } finally { this.liveChecks = null; }
  }

  /** 各板块「上次检查至今」覆盖的报错条数。 */
  private countScanned(sinceMs: number, checkOf: (board: BoardId) => Check): void {
    const from = beijingDateKey(sinceMs);
    for (const [date, day] of Object.entries(this.deps.errorStats.store.state.buckets)) {
      if (date < from) continue;
      for (const [key, b] of Object.entries(day)) if (b.last >= sinceMs) checkOf(boardOfFingerprint(key.split("\u0001")[1] ?? "")).scanned += b.n;
    }
    for (const f of this.deps.traceFindings()) if (Date.parse(f.lastSeen) >= sinceMs) checkOf(boardOfTrace(f.component, f.errorType, f.triage?.title)).scanned += f.occurrences;
  }

  /* ------------------------------ 单条结论的判定与处置 ------------------------------ */

  /**
   * 一条候选：先算分析账（收益 = 频次 × 单次损耗档），收益太小直接判不修，
   * 值得做的再判改动类别与投入，最后**不在这里开会话**——名额按 ROI 排序，统一在 nightly 里分配。
   */
  private async handle(item: IntakeItem, check: Check, now: Date, budget: RunBudget, rank: number, allowLaunch = true): Promise<{ finding: Finding; created: boolean; launch?: LaunchRequest; deferred?: boolean }> {
    const { store } = this.deps;
    if (item.source === "trace" && !requiresDeployConfirm(item)) {
      // 同一次分诊既投候选又更新监护证据。强证据由本轮收尾对账统一撤回，不再并行开一个修复。
      const reverting = store.state.findings.find(f => f.guard?.status === "reverting" && f.guard.fingerprints?.includes(item.key));
      if (reverting) return { finding: reverting, created: false };
      const at = this.now();
      const watching = store.state.findings.filter(f => f.guard?.status === "watching" && this.guardCurrent(f, at));
      if (watching.length) {
        const traces = this.deps.traceFindings().filter(t => t.fingerprint === item.key);
        const owner = watching.find(f => this.guardHits(f, at, traces).length > 0);
        if (owner) return { finding: owner, created: false };
        item = withGuardReview(item, watching, at.getTime(), traces.find(t => t.firstSeen === item.impact?.firstSeen)?.faultFrame);
      }
    }
    const reused = this.reusableFor(item, now);
    if (reused) {
      if (requiresDeployConfirm(item)) reused.requireDeployConfirm = true;
      // 先基于旧影响面和旧基准判定是否需要打破 no-fix 重开，再写入最新影响面（避免 touchImpact 先覆盖旧频次）
      const reopen = this.shouldReopenNoFix(reused, item, now);
      store.touchImpact(reused, item.impact);
      // 簇键合并：同一现象的新指纹挂到已有结论上，不再另起一条
      if (item.doctors?.length) reused.doctors = [...(reused.doctors ?? []), ...item.doctors].slice(-100);
      const members = item.source === "cache" && reused.key !== item.key
        ? [item.key, ...(item.members ?? []).filter(key => key !== reused.key)] : item.members;
      if (store.addMembers(reused, members) && reused.analysis.length < 40) {
        reused.analysis.push(item.source === "cache" ? "同一缓存异常已按运行时、模型和异常类型跨版本合并。"
          : `又出现同类：${[...new Set(item.members ?? [])].join("、") || item.key}（簇键 ${item.key}）`);
      }
      // 老数据：启动失败当时记成了「等你审核」，没有失败次数。按失败补记一次，别让它永远等人。
      if (reused.result === "awaiting-human" && (reused.failedAttempts ?? 0) === 0 && reused.resultReason.startsWith("没能启动修复会话")) {
        reused.failedAttempts = 1;
        store.setResult(reused, "failed", reused.resultReason);
      }
      const queued = reused.result === "awaiting-human" && reused.resultReason.startsWith(QUEUE_PREFIX);
      const failed = reused.result === "failed";
      // 人明确说过「不修复」的不再自己翻案
      const humanDecided = reused.resultReason.startsWith("你决定不修复");
      // 修复中 / 评估中的不重新评估：否则 14 天前的老结论会在有会话跑着的时候被再开一个
      const inFlight = reused.result === "fixing" || reused.result === "evaluating";
      const stale = !humanDecided && !inFlight && !awaitingDeploy(reused) && (reused.result === "no-fix" ? reopen.reopen : roiStale(reused.roi, reused.impact, now));
      if (failed || queued || stale) {
        const attempts = reused.failedAttempts ?? 0;
        const blocked = failed ? this.retryBlock(reused) : undefined;
        if (blocked) {
          // 安全红线的等人；其余的放下（次数翻倍、满 14 天或复发会再评），不交人
          if (reused.autonomy?.lane === "redline") store.setResult(reused, "awaiting-human", blocked);
          else this.abandon(reused, blocked);
          store.mutate(() => undefined);
          return { finding: reused, created: false };
        }
        if (item.source === "metric" || item.source === "cache") {
          reused.title = item.title;
          reused.conclusion = item.reason;
          if (item.plan.proposal.length || item.plan.acceptance.length) reused.plan = item.plan;
          for (const ref of item.refs ?? []) {
            if (!reused.tasks.some((t) => t.href && ref.href && t.href === ref.href)) store.addTask(reused, ref);
          }
        }
        if (failed || queued) reused.analysis.push(`第 ${attempts + 1} 次尝试处理（上次：${clip(reused.resultReason, 80)}）`);
        if (stale) reused.analysis.push(failed || queued ? "重新算一次分析账" : (reopen.reason ?? "满 14 天或次数翻倍，重新看收益"));
        store.setResult(reused, "evaluating", failed || queued ? `准备第 ${attempts + 1} 次处理` : "重新评估");
        const out = await this.dispose(reused, item, check, budget, rank, allowLaunch);
        store.mutate(() => undefined);
        return { finding: reused, created: false, ...out };
      }
      // 处理中 / 已分析过：只更新影响面和排序收益，不覆写判定基准频次（防止温和增长冲掉翻倍判定）
      if (reused.roi) this.revalue(reused);
      store.mutate(() => undefined);
      return { finding: reused, created: false };
    }
    // 修复刚上线、还在观察期的同一问题：没有新增就挂在原结论下（不再开会话重修一遍）；有新增记复发，在原结论上重开
    const watched = item.source === "ui" ? undefined : store.watching(item.board, item.key, item.source === "cache" ? item.members : undefined);
    if (watched) {
      if (requiresDeployConfirm(item)) watched.requireDeployConfirm = true;
      const ev = this.evidenceAfterFix(watched, item);
      if (!ev.recurred) {
        store.mutate(() => undefined);
        return { finding: watched, created: false };
      }
      this.markRecurred(watched, item, ev.basis);
      if (item.source === "cache") {
        for (const ref of item.refs ?? []) {
          if (!watched.tasks.some(t => t.href === ref.href)) store.addTask(watched, ref);
        }
      }
      const out = await this.dispose(watched, item, check, budget, rank, allowLaunch);
      store.mutate(() => undefined);
      return { finding: watched, created: false, ...out };
    }
    // 另一路来源已经覆盖这条根因：挂到那条结论下面，不另起一条
    if (item.coveredBy) {
      const covered = store.state.findings.find((f) => f.key === item.coveredBy);
      if (covered) {
        if (requiresDeployConfirm(item)) covered.requireDeployConfirm = true;
        store.touchImpact(covered, item.impact);
        store.addTask(covered, { type: "notice", label: `另一来源也报了同一根因（${item.source}）` });
        store.setResult(covered, covered.result, covered.resultReason);
        return { finding: covered, created: false };
      }
    }
    // 界面方案：同页 7 天内还没处理的问题带进这张新卡（对比图按合并后的清单一次生成），旧卡随后收到它下面
    const carried = item.source === "ui" ? this.carryUiIssues(item, now) : undefined;
    if (carried) item = carried.item;
    const at = now.toISOString();
    const finding: Finding = {
      id: randomUUID().slice(0, 10), board: item.board, source: item.source, key: item.key, title: item.title,
      conclusion: item.reason, analysis: item.analysis, doctors: item.doctors ? [...item.doctors] : [], verdict: item.verdict, confidence: item.confidence, fixClass: "none",
      result: "no-fix", resultReason: "", tasks: [], history: [], createdAt: at, updatedAt: at, failedAttempts: 0,
      ...(item.plan.proposal.length || item.plan.acceptance.length ? { plan: item.plan } : {}),
      ...(item.uiContext ? { uiContext: item.uiContext } : {}),
      ...(item.uiIssues?.length ? { uiIssues: item.uiIssues } : {}),
      ...(item.members?.length ? { members: [...new Set(item.members)] } : {}),
      ...(requiresDeployConfirm(item) ? { requireDeployConfirm: true } : {}),
      ...(item.proposalOnly ? { proposalOnly: true } : {}),
      ...(item.promoteTo ? { promoteTo: item.promoteTo } : {})
    };
    store.touchImpact(finding, item.impact);
    for (const ref of item.refs ?? []) store.addTask(finding, ref);
    store.mutate((s) => { s.findings.push(finding); });
    for (const old of carried?.from ?? []) this.absorbUiCard(old, finding.id, UI_MERGED_REASON);
    const out = await this.dispose(finding, item, check, budget, rank, allowLaunch);
    store.mutate(() => undefined);
    return { finding, created: true, ...out };
  }

  /** 还停在「等你批方案」的界面卡片：没开过修复会话、没有提交（批准之后的不动）。 */
  private uiCards(): Finding[] {
    return this.store.state.findings.filter((f) => f.source === "ui" && !f.parentId && !!f.uiContext?.route
      && (f.result === "awaiting-human" || f.result === "failed" || (f.result === "evaluating" && f.uiPreview?.status === "generating"))
      && !f.tasks.some((t) => t.type === "session" || t.type === "commit"));
  }

  /** 界面方案是否暂停出新的：等你看的方案覆盖的页面数超过 UI_PENDING_PAUSE。 */
  uiPause(): { paused: boolean; pages: number; limit: number } {
    const pages = new Set(this.uiCards().map((f) => f.uiContext!.route)).size;
    return { paused: pages > UI_PENDING_PAUSE, pages, limit: UI_PENDING_PAUSE };
  }

  /** 一条旧的界面卡收到同页的新卡下面：不再单独等人决定，正在生成的对比图也不用再等。 */
  private absorbUiCard(f: Finding, parentId: string, reason: string): void {
    f.parentId = parentId;
    if (f.uiPreview?.status === "generating") f.uiPreview = { ...f.uiPreview, status: "pending", error: "方案已被同页的新方案取代，不再生成对比图" };
    this.store.setResult(f, "no-fix", reason);
  }

  /**
   * 同页出新方案时：把 UI_MERGE_DAYS 天内还没处理的旧卡里的问题带进新候选（同原则同元素不重复，总数不超过 UI_CARD_MAX_ISSUES）。
   * 没有可带的返回 undefined。更早的旧卡不带，稍后由 collapseUiCards 记为过期。
   */
  private carryUiIssues(item: IntakeItem, now: Date): { item: IntakeItem; from: Finding[] } | undefined {
    const route = item.uiContext?.route;
    if (!route) return undefined;
    const norm = (i: { principle: string; element: string }) => `${i.principle}\u0001${i.element.replace(/[\s\p{P}]/gu, "")}`;
    const issues = [...(item.uiIssues ?? [])];
    const seen = new Set(issues.map(norm));
    const proposal = [...item.plan.proposal];
    const from: Finding[] = [];
    const recent = this.uiCards()
      .filter((f) => f.uiContext!.route === route && now.getTime() - Date.parse(f.createdAt) <= UI_MERGE_DAYS * 86_400_000)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const added: UiIssueRecord[] = [];
    for (const f of recent) {
      let took = false;
      for (const i of uiIssuesOf(f)) {
        if (seen.has(norm(i)) || issues.length >= UI_CARD_MAX_ISSUES) continue;
        // 带进新卡的旧问题记下是哪晚发现的（页面按日期写「合并了哪几晚」）
        const carriedIssue: UiIssueRecord = { ...i, foundAt: (i as UiIssueRecord).foundAt ?? f.createdAt };
        seen.add(norm(i)); issues.push(carriedIssue); added.push(carriedIssue); took = true;
      }
      if (!took) continue;
      from.push(f);
      for (const step of f.plan?.proposal ?? []) if (!proposal.includes(step) && proposal.length < 12) proposal.push(step);
    }
    if (!added.length) return undefined;
    const line = (i: UiIssueRecord) => `${PRINCIPLE_LABEL[i.principle] ?? i.principle}｜${i.element}：${i.problem}（建议：${i.suggestion}）`;
    const days = [...new Set(from.map((f) => f.createdAt.slice(5, 10)))].sort().join("、");
    return { from, item: {
      ...item, uiIssues: issues, ...(from.some(requiresDeployConfirm) ? { requireDeployConfirm: true } : {}),
      title: `界面巡检：${routeNameOf(route)} ${issues.length} 处不符合设计原则`.slice(0, 60),
      plan: { ...item.plan, proposal, rootCause: [item.plan.rootCause, ...added.map(line)].filter(Boolean).join("；") },
      analysis: [...item.analysis, `并入同页此前还没处理的 ${added.length} 处问题（来自 ${days} 的巡检）：${added.map((i) => i.element).join("、")}。预览时先核对这些问题在当前版本是否还在，已不存在的在说明里注明并跳过。`]
    } };
  }

  /** 一页只留最新一张界面卡：同页更早的、还没处理的旧卡收到最新那张下面（记过期）。返回收起的条数。 */
  private collapseUiCards(): number {
    const byRoute = new Map<string, Finding[]>();
    for (const f of this.uiCards()) byRoute.set(f.uiContext!.route, [...(byRoute.get(f.uiContext!.route) ?? []), f]);
    let n = 0;
    for (const list of byRoute.values()) {
      if (list.length < 2) continue;
      const [keep, ...older] = list.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      for (const f of older) { this.absorbUiCard(f, keep!.id, UI_EXPIRED_REASON); n++; }
    }
    if (n) this.store.mutate(() => undefined);
    return n;
  }

  /**
   * 这个问题在修复上线之后最近一次出现的时间（平台自己能直接查到的来源才有）：
   * 错误统计按指纹查每日桶，链路结论按指纹查最近出现时间。查不到返回 undefined。
   */
  private directLastSeen(f: Finding): number | undefined {
    const keys = new Set([f.key, ...(f.members ?? [])]);
    let latest: number | undefined;
    const take = (ms: number) => { if (Number.isFinite(ms) && (latest === undefined || ms > latest)) latest = ms; };
    if (f.source === "stats") {
      for (const day of Object.values(this.deps.errorStats.store.state.buckets ?? {})) {
        for (const [key, b] of Object.entries(day as Record<string, { last?: number }>)) {
          if (keys.has(key.split("\u0001")[1] ?? "") && typeof b.last === "number") take(b.last);
        }
      }
    } else if (f.source === "trace" || f.source === "report") {
      for (const t of this.deps.traceFindings()) if (keys.has(t.fingerprint)) take(Date.parse(t.lastSeen));
    }
    return latest;
  }

  /**
   * 观察期里又收到同一问题的候选：是真的又出现了，还是窗口里修复前的旧次数？
   * 依次看：候选自带的最近出现时间 → 平台直接查到的最近出现时间 → 次数有没有比上线时多。
   */
  private evidenceAfterFix(f: Finding, item?: IntakeItem): { recurred: boolean; basis: string } {
    const since = Date.parse(f.verify?.since ?? f.updatedAt) + OBSERVE_GRACE_MS;
    const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
    const own = parseFindingTimeMs(item?.impact?.lastSeen);
    const direct = this.directLastSeen(f);
    const seen = [own, direct].filter((x): x is number => typeof x === "number" && Number.isFinite(x));
    if (seen.length) {
      const last = Math.max(...seen);
      return last > since
        ? { recurred: true, basis: `修复上线后又出现（最近一次 ${stamp(last)} UTC）` }
        : { recurred: false, basis: "修复上线后没有新增" };
    }
    const base = f.verify?.baseline;
    const occ = item?.impact?.occurrences ?? 0;
    if (base !== undefined && occ > base) return { recurred: true, basis: `次数比修复上线时多（${base} → ${occ}）` };
    return { recurred: false, basis: "次数没有比修复上线时多" };
  }

  /** 记复发并在原结论上重开：带着上次的修复记录重新处置，不另起一条（同一个问题的历史留在一处）。 */
  private markRecurred(f: Finding, item: IntakeItem, basis: string): void {
    const { store } = this.deps;
    const at = this.now().toISOString();
    const n = (f.recurrences ?? 0) + 1;
    const prev = f.verify;
    if (f.guard?.status === "watching") { f.guard.status = "cleared"; f.guard.at = at; }
    f.recurrences = n;
    f.verify = { ...(prev ?? { since: f.updatedAt, until: f.updatedAt }), status: "recurred", recurredAt: at, basis };
    store.touchImpact(f, item.impact);
    f.title = item.title; f.conclusion = item.reason;
    if (item.plan.proposal.length || item.plan.acceptance.length) f.plan = item.plan;
    f.failedAttempts = 0; delete f.transientFailures; delete f.retryMode; delete f.deployRetries;
    f.analysis.push(`复发（第 ${n} 次）：上次修复${prev?.commit ? ` ${prev.commit.slice(0, 7)}` : ""}于 ${(prev?.since ?? "").slice(0, 10)} 上线，${basis}。这次先查上次为什么没修住，不要重复上次的改法。`);
    store.setResult(f, "evaluating", `复发（第 ${n} 次）：${basis}，重新处置`);
  }

  /**
   * 判定与处置（新建 / 重试 / 复评共用）。顺序按已经确认的口径：
   * 一、收益（频次 × 单次损耗档，已有分析账就复用）；二、收益太小 → 不修（可回收）；
   * 三、值得做 → 改动类别 → 投入档 → ROI；四、需要自动修的返回 launch 请求，由 nightly 按 ROI 排名分配名额。
   */
  private async dispose(finding: Finding, item: IntakeItem, check: Check, budget: RunBudget, rank: number, allowLaunch: boolean): Promise<{ launch?: LaunchRequest; deferred?: boolean }> {
    const { store } = this.deps;
    const tally = roiTally(check);
    const planTexts = [finding.title, item.plan.title, item.plan.rootCause, ...item.plan.proposal];
    // 先评文字，只有最终通过的版本才自动出图。
    if (item.source === "ui") {
      finding.fixClass = "perceptible";
      this.setLane(finding, stricter({ lane: "ui-flow", reason: "界面巡检出的界面问题" }, laneOf({ texts: planTexts })));
      if (!await this.reviewUiPlan(finding, check)) return { deferred: isQueued(finding) };
      if (finding.uiPreview?.status === "ready") {
        store.setResult(finding, "awaiting-human", "方案评审通过，待核实对比图");
      } else if (finding.uiPreview?.status !== "generating") {
        await this.startUiPreview(finding, finding.uiPreview?.lastError);
      }
      return { deferred: isQueued(finding) };
    }
    // 经验升级提议：文档 / 测试类按自动通道处理；规则 / 工具流程类属于「流程」，AI 评审一致才自动做；碰安全红线的交人。
    if (item.proposalOnly) {
      finding.proposalOnly = true;
      if (item.promoteTo) finding.promoteTo = item.promoteTo;
      if (item.verdict === "skip") { store.setResult(finding, "no-fix", `AI 评审不建议升级：${clip(item.reason, 160)}`); return {}; }
      const lane = laneOf({ ...(item.promoteTo ? { promoteTo: item.promoteTo } : {}), texts: planTexts });
      this.setLane(finding, lane);
      // 同一主题已经有还没处理完的提议：并进那一条，不另起一条重复评审 / 重复等人
      if (await this.mergeSameTopic(finding, item, check)) return {};
      if (lane.lane === "redline" || !allowLaunch || this.deps.autoDocPromote === false) { store.setResult(finding, "awaiting-human", lane.lane === "redline" ? `${PROPOSAL_WAITING}；${lane.reason}，按约定交你决定` : PROPOSAL_WAITING); return {}; }
      const blocked = this.retryBlock(finding);
      if (blocked) { this.abandon(finding, blocked); return {}; }
      const confident = item.verdict === "do" && item.confidence === "high";
      // 文档类把握高：直接起草（只许改文档，提交后核对没越界就自动上线）
      if (item.promoteTo === "doc" && confident) {
        store.setResult(finding, "awaiting-human", PROPOSAL_WAITING);
        return { launch: { finding, plan: item.plan, mode: "confirm", why: "文档类经验升级，自动开会话起草（只改文档，核对后自动上线）", check, lane: "doc-promote" } };
      }
      if (item.promoteTo === "test" && confident) return { launch: { finding, plan: item.plan, mode: "gated", why: "测试类经验升级，自动补测试（按实际改动核对后自动上线）", check } };
      // 规则 / 工具流程，或把握不够高的文档 / 测试提议：请多个 AI 评审，一致认可才自动做；全票反对先按意见改一版再评
      if (!this.moneyLeft()) { this.deferForBudget(finding, "money", check); return { deferred: true }; }
      const review = await this.reviewOrRevise(finding, item.plan, "ui-flow", check);
      const settled = this.settleReview(finding, review, check, (summary) => `${PROPOSAL_WAITING}；${SPLIT_TEXT}，需要你定：${clip(summary, 200)}`);
      if (settled) return settled;
      this.approve(finding, { allowVisible: true });
      const tag = review.revised ? "（按评审意见改过一版）" : "";
      if (item.promoteTo === "doc") return { launch: { finding, plan: review.plan, mode: "confirm", why: `文档类经验升级，AI 评审一致认可${tag}，自动起草（核对后自动上线）`, check, lane: "doc-promote" } };
      return { launch: { finding, plan: review.plan, mode: "gated", why: `经验升级，AI 评审一致认可${tag}，自动修改（按实际改动核对后自动上线）`, check } };
    }
    // 来源规定要人来定的（效果观察自动修满次数仍没达到预期）：不判收益、不开会话
    if (item.askHuman) {
      store.setResult(finding, "awaiting-human", item.askHuman);
      return {};
    }
    // 一、收益
    if (item.presetLoss) {
      // 规则型来源（每晚全部测试连红）：单次损耗档是定好的，不花钱让模型判，也不占每晚的分析名额
      const occ = Math.max(1, finding.impact?.occurrences ?? 0);
      const fresh = !finding.roi || finding.roi.occurrences !== occ || finding.roi.lossTier !== item.presetLoss.lossTier;
      if (fresh) {
        const entry: RoiEntry = { lossTier: item.presetLoss.lossTier, lossReason: item.presetLoss.reason, occurrences: occ, baseOccurrences: occ, benefit: benefitOf(finding.impact, item.presetLoss.lossTier), at: this.now().toISOString(), model: "规则" };
        finding.roi = entry;
        finding.analysis.push(`分析账：${roiText(entry)}（单次损耗${LOSS_LABEL[entry.lossTier]}：${entry.lossReason}）`);
      }
      tally.judged++;
    } else if (roiStale(finding.roi, finding.impact, this.now())) {
      if (budget.analyses <= 0) {
        tally.deferred++;
        store.setResult(finding, "awaiting-human", `${QUEUE_PREFIX}按次数排在今晚第 ${rank} 位，没排上分析（每晚最多给 ${ROI_TOP_INPUT} 条新候选判收益），明晚接着排`);
        return { deferred: true };
      }
      if (!this.moneyLeft()) { this.deferForBudget(finding, "money", check); return { deferred: true }; }
      budget.analyses--;
      const evidence = item.source === "cache" ? item : finding;
      const judged = await judgeLoss(this.deps.port, store.boardSettings(item.board), {
        title: finding.title, conclusion: finding.conclusion, analysis: evidence.analysis, ...(evidence.impact ? { impact: evidence.impact } : {})
      }, this.now);
      check.costUsd = round6(check.costUsd + judged.costUsd);
      tally.judged++; tally.fresh++;
      if (judged.doctor) (finding.doctors ??= []).push(judged.doctor);
      if (!judged.ok) {
        // 判不出来不硬丢：照原判定继续，但把原因写进分析过程
        finding.analysis.push(`没能判收益（${clip(judged.error, 120)}），这条按原判定继续`);
      } else {
        const occ = Math.max(1, finding.impact?.occurrences ?? 0);
        const entry: RoiEntry = {
          lossTier: judged.value.lossTier, lossReason: judged.value.reason,
          occurrences: occ, baseOccurrences: occ, benefit: benefitOf(finding.impact, judged.value.lossTier),
          at: this.now().toISOString(), model: judged.model
        };
        finding.roi = entry;
        finding.analysis.push(`分析账：${roiText(entry)}（单次损耗${LOSS_LABEL[entry.lossTier]}：${entry.lossReason}）`);
      }
    } else {
      tally.judged++;
      if (finding.roi) this.revalue(finding, { updateBaseline: true });
    }
    // 二、收益太小：不修，但满 14 天或次数翻倍会自己回来。
    // 次数未知（用户上报这类）不按频次卡：没有频次就没法算收益，硬丢等于把线索丢了。
    const frequencyKnown = (finding.impact?.occurrences ?? 0) > 0;
    if (finding.roi && !frequencyKnown) finding.analysis.push("次数未知，收益按最少算（只参与排序，不因此判不值得做）");
    // 复发的问题不按收益门槛丢：它上一次已经判过值得修、也修过了，没修住比「次数少」更要紧
    const recurring = finding.verify?.status === "recurred";
    if (recurring && finding.roi && finding.roi.benefit < ROI_MIN_BENEFIT) finding.analysis.push("复发的问题不按收益门槛丢弃，继续处置");
    if (finding.roi && frequencyKnown && finding.roi.benefit < ROI_MIN_BENEFIT && !recurring) {
      tally.dropped++;
      store.setResult(finding, "no-fix", `收益太小，不值得专门修：${roiText(finding.roi)}。满 14 天或次数翻倍会重新评估`);
      return {};
    }
    // 三、值得做：AI 判「不需要修」的照判；拿不准的不再直接交人——按改动通道处置，自动通道先查后修
    if (item.verdict === "skip") {
      store.setResult(finding, "no-fix", `AI 评估不需要修复：${clip(item.reason, 160)}`);
      return {};
    }
    const unsure = item.verdict === "unsure" || item.confidence === "low";
    if (!this.moneyLeft()) { this.deferForBudget(finding, "money", check); return { deferred: true }; }
    const cfg = store.boardSettings(item.board);
    const c = await classify(this.deps.port, cfg, item.plan, this.now);
    if (c.doctor) (finding.doctors ??= []).push(c.doctor);
    check.costUsd = round6(check.costUsd + c.costUsd);
    if (!c.ok) {
      store.setResult(finding, "awaiting-human", `${QUEUE_PREFIX}没能判断改动类别（${clip(c.error, 120)}），明晚再判`);
      return { deferred: true };
    }
    const v = c.value;
    finding.fixClass = v.perceptible ? "perceptible" : v.size;
    finding.analysis.push(`改动类别：${v.perceptible ? "涉及用户可感知的改动" : v.size === "small" ? "无感知小修" : "无感知大改"}（${v.reason}）${v.files.length ? `；预计涉及：${v.files.join("、")}` : ""}`);
    // 投入档：由改动面推，和收益一起算成 ROI
    const cost = costTierOf(v);
    this.setCost(finding, cost.costTier, cost.reason);
    tally.worthDoing++;
    const lane = stricter(laneOf({ texts: planTexts }), laneOf({ perceptible: v.perceptible, ...(v.flow ? { flow: true } : {}), files: v.files, texts: planTexts }));
    this.setLane(finding, lane);
    if (lane.lane === "redline") {
      store.setResult(finding, "awaiting-human", `安全红线：${lane.reason}。方案已准备好，按约定等你决定`);
      return {};
    }
    const blocked = this.retryBlock(finding);
    if (blocked) { this.abandon(finding, blocked); return {}; }
    if (!allowLaunch) {
      store.setResult(finding, "awaiting-human", "需要开一个修复会话，这一轮不自动开（迁移 / 手动安排），交给你");
      return {};
    }
    // 界面 / 流程：请多个 AI 评审，一致认可才自动做；意见不一致 / 拿不准才交人
    if (lane.lane === "ui-flow") {
      const review = await this.reviewOrRevise(finding, item.plan, "ui-flow", check);
      const settled = this.settleReview(finding, review, check, (summary) => `${lane.reason}，${SPLIT_TEXT}，需要你定：${clip(summary, 200)}`);
      if (settled) return settled;
      this.approve(finding, { allowVisible: true, ...(v.size === "large" ? { allowLarge: true } : {}) });
      return { launch: { finding, plan: review.plan, mode: "gated", why: `${lane.reason}，AI 评审一致认可${review.revised ? "（按评审意见改过一版）" : ""}，自动修复（按实际改动核对后自动上线）`, check } };
    }
    // 自动通道：无感知且没碰核心路径——先修、提交后按实际改动核对，通过就自动上线；拿不准的先查后修（查不出就不改）
    const why = unsure ? "AI 对根因拿不准，先查后修（核实后不需要改就不提交）" : v.size === "small" ? "无感知小修，先修再按实际改动核对" : "无感知但方案较大，让会话只做能自动上线的一小块，按实际改动核对";
    // 需要单独确认部署的来源，在 launch 统一收紧模式，覆盖评审、重试和次日接续。
    if (v.size === "small" || !v.touchesCore) {
      return { launch: { finding, plan: item.plan, mode: "gated", why, check } };
    }
    // 碰核心路径的大改：先请多个模型评估风险收益，认可才自动做；不认可就放下（次数翻倍或复发再评）
    store.setResult(finding, "evaluating", "改动较大，正在请多个模型分别评估风险和收益");
    const review = await this.reviewOrRevise(finding, item.plan, "risk", check);
    // 用户看不到的大改：有赞有反也不交人，直接放下（次数翻倍或复发再评）
    if (review.outcome === "split") {
      store.setResult(finding, "no-fix", `${ABANDON_PREFIX}改动较大，多个 AI 评审没有都认可直接做（${clip(review.summary, 200)}）。次数翻倍、满 14 天或复发会再评`);
      return {};
    }
    const settled = this.settleReview(finding, review, check, () => "");
    if (settled) return settled;
    this.approve(finding, { allowLarge: true });
    return { launch: { finding, plan: review.plan, mode: "gated", why: "碰核心路径的大改，多模型评估一致认可，自动修复（按实际改动核对后自动上线）", check } };
  }

  /* ------------------------------ 自治处置的小工具 ------------------------------ */

  private setLane(f: Finding, lane: LaneVerdict): void {
    const prev = f.autonomy;
    f.autonomy = { ...(prev ?? {}), lane: lane.lane, reason: lane.reason };
    if (prev?.lane !== lane.lane) f.analysis.push(`处置通道：${LANE_LABEL[lane.lane]}（${lane.reason}）`);
  }

  private approve(f: Finding, grants: { allowVisible?: boolean; allowLarge?: boolean }): void {
    f.autonomy = { ...(f.autonomy ?? { lane: "auto", reason: "" }), approvedBy: "ai", ...grants };
  }

  /** 请多个模型评审（风险收益 / 界面流程 / 实际改动），记下评审过程；花费记进检查或当天的零散花费。 */
  private async aiReview(f: Finding, plan: Plan, kind: ReviewKind, check?: Check, context?: string, visual?: UiReviewBatch): Promise<ReviewOutcome> {
    // 没配评审席位：等同于评审模型都不可用（不是不认可），由调用方排到下一轮
    if (!this.deps.riskReviewers) { const verdict: RiskVerdict = { go: false, votes: [], failed: [], skipped: ["没有配置评审模型"], summary: "没有配置评审模型", costUsd: 0 }; return { go: false, noQuota: true, summary: verdict.summary, verdict }; }
    const reviewers = await this.deps.riskReviewers(kind, !!visual);
    const verdict = await evaluateRisk(plan, this.now, reviewers, { kind, context, visual });
    if (check) check.costUsd = round6(check.costUsd + verdict.costUsd); else this.spendExtra(verdict.costUsd);
    const noQuota = !verdict.go && verdict.votes.length === 0 && !verdict.failed.length && !!verdict.skipped?.length;
    const what = visual ? "实际截图验收" : kind === "ui-flow" ? "界面 / 流程评审" : kind === "diff" ? "实际改动评审" : "多模型评估";
    this.store.addTask(f, { type: "evaluation", label: verdict.go ? `${what}：一致认可` : noQuota ? `${what}：评审模型暂时都不可用` : `${what}：没有都认可` });
    if (verdict.doctors?.length) (f.doctors ??= []).push(...verdict.doctors);
    f.analysis.push(`${what}：\n${verdict.summary}`);
    return { go: verdict.go, noQuota, summary: verdict.summary, verdict };
  }

  /**
   * 评审 + 全票反对退回重做（用户 2026-12-18 确认）：
   * 有效意见全部不认可的，不算「意见不一致」——按评审意见让模型改一版方案（不留选择题、收窄范围、根因先查证），再评一次；
   * 第二次的结论就是最终走向。改出来的方案碰到安全红线的不采用（按全票反对处理）。
   */
  private async reviewOrRevise(f: Finding, plan: Plan, kind: ReviewKind, check?: Check, context?: string): Promise<ReviseReview> {
    if (!this.moneyLeft()) return { outcome: "money", plan, summary: "模型预算用完", revised: false };
    const first = await this.aiReview(f, plan, kind, check, context);
    if (first.noQuota) return { outcome: "noQuota", plan, summary: first.summary, revised: false };
    const split = reviewSplit(first.verdict);
    if (split !== "rejected") return { outcome: split, plan, summary: first.summary, revised: false };
    const revised = await this.revise(f, plan, first.summary, check, context);
    if (revised === "money") return { outcome: "money", plan, summary: first.summary, revised: false };
    if (!revised) return { outcome: "rejected", plan, summary: first.summary, revised: false };
    if (!this.moneyLeft()) return { outcome: "money", plan: revised, summary: first.summary, revised: true };
    const second = await this.aiReview(f, revised, kind, check, context);
    if (second.noQuota) return { outcome: "noQuota", plan: revised, summary: second.summary, revised: true };
    return { outcome: reviewSplit(second.verdict), plan: revised, summary: second.summary, revised: true };
  }

  /** 按评审意见改一版方案并记到结论上；改不出来 / 改出来碰红线返回 undefined，预算用完返回 money。 */
  private async revise(f: Finding, plan: Plan, objections: string, check?: Check, context?: string): Promise<Plan | "money" | undefined> {
    if (!this.moneyLeft()) return "money";
    const r = await revisePlan(this.deps.port, this.store.boardSettings(f.board), plan, objections, this.now, context);
    if (check) check.costUsd = round6(check.costUsd + r.costUsd); else this.spendExtra(r.costUsd);
    if (r.doctor) (f.doctors ??= []).push(r.doctor);
    if (!r.ok) { f.analysis.push(`评审都没认可，按评审意见改方案没改出来（${clip(r.error, 120)}）`); return undefined; }
    const red = redlineText([r.plan.title, r.plan.rootCause, ...r.plan.proposal].join("\n"));
    if (red) { f.analysis.push(`评审都没认可，改出来的方案碰到安全红线（「${red}」），不采用`); return undefined; }
    f.plan = r.plan;
    f.autonomy = { ...(f.autonomy ?? { lane: "auto", reason: "" }), revisedAt: this.now().toISOString() };
    this.store.addTask(f, { type: "evaluation", label: "评审都没认可，按意见改了一版方案" });
    f.analysis.push(`评审都没认可，按评审意见改了一版方案再评：${clip(r.plan.title, 60)}；${clip(r.plan.proposal.join("；"), 400)}（取舍：${clip(r.plan.risk, 160)}）`);
    return r.plan;
  }

  /**
   * 评审走向的统一落账（go 返回 undefined，由调用方开会话）：
   * 有赞有反 → 交人；全票反对（改过一版仍不过）→ 放下；没凑齐两份意见 / 评审模型不可用 → 排到下一轮；预算用完 → 排到明天。
   */
  private settleReview(f: Finding, review: ReviseReview, check: Check | undefined, splitReason: (summary: string) => string): { deferred?: boolean } | undefined {
    const { store } = this.deps;
    switch (review.outcome) {
      case "go": return undefined;
      case "split": store.setResult(f, "awaiting-human", splitReason(review.summary)); return {};
      case "rejected": this.drop(f, `${REJECTED_TEXT}（${clip(review.summary, 160)}）`); return {};
      case "money": this.deferForBudget(f, "money", check); return { deferred: true };
      case "noQuota": store.setResult(f, "awaiting-human", `${QUEUE_PREFIX}评审模型暂时都不可用，明晚再评`); return { deferred: true };
      case "incomplete": store.setResult(f, "awaiting-human", `${QUEUE_PREFIX}评审没凑齐两份有效意见，明晚再评`); return { deferred: true };
    }
  }

  /**
   * 经验升级提议按主题去重：和还没处理完的提议是同一件事（同一根因 / 同一套机制改动）就并进那一条（记成它的子项），
   * 不再单独评审、单独等人。判不出来照常往下走。返回是否已并入。
   */
  private async mergeSameTopic(f: Finding, item: IntakeItem, check: Check): Promise<boolean> {
    const open = this.store.state.findings.filter((x) => x.id !== f.id && !x.parentId && x.proposalOnly
      && (x.result === "awaiting-human" || x.result === "evaluating" || x.result === "fixing"));
    if (!open.length || !this.deps.port || !this.moneyLeft()) return false;
    const brief = (x: Finding) => ({ id: x.id, title: x.title.replace(/^经验升级：/, ""), rootCause: x.plan?.rootCause ?? x.conclusion, proposal: x.plan?.proposal ?? [] });
    const r = await sameTopic(this.deps.port, this.store.boardSettings(f.board), { id: f.id, title: item.plan.title || f.title, rootCause: item.plan.rootCause, proposal: item.plan.proposal }, open.map(brief), this.now);
    check.costUsd = round6(check.costUsd + r.costUsd);
    if (r.doctor) (f.doctors ??= []).push(r.doctor);
    if (!r.ok || !r.same) return false;
    const target = open.find((x) => x.id === r.same)!;
    if (requiresDeployConfirm(f)) target.requireDeployConfirm = true;
    f.parentId = target.id;
    f.analysis.push(`和「${clip(target.title, 50)}」是同一主题（${clip(r.reason, 100)}），并进那一条一起处理`);
    this.store.setResult(f, "no-fix", `同一主题已有提议「${clip(target.title, 50)}」，并进那一条一起处理`);
    this.store.addMembers(target, [f.key, ...(f.members ?? [])]);
    this.store.addTask(target, { type: "notice", label: `同一主题的提议又出现一次，已并入（${clip(f.title, 40)}）` });
    return true;
  }

  /** 放下这次自动修复：不交人，分支保留；次数翻倍、满 14 天或复发会再评。 */
  private abandon(f: Finding, reason: string, collectNotes?: Array<{ id: string; text: string }>): void {
    this.drop(f, reason);
    this.emitFindingResult(f, collectNotes);
  }

  /** 静默放下：评审没通过、对比图没做出来这类还没开过会话的，不单独发通知，结果进日报。 */
  private drop(f: Finding, reason: string): void {
    f.analysis.push(`${ABANDON_PREFIX}${reason}`);
    this.store.setResult(f, "no-fix", `${ABANDON_PREFIX}${clip(reason, 200)}（修复分支保留；次数翻倍、满 14 天或复发会再评）`);
  }

  /** 这条结论能不能不经人直接处理：安全红线、人批准过的（人要亲自看着上线）都不行。 */
  private autonomous(f: Finding): boolean {
    return f.autonomy?.lane !== "redline" && f.autonomy?.approvedBy !== "human" && f.notifyOrigin !== "human";
  }

  /* ------------------------------ 每日预算 ------------------------------ */

  private readonly usage = new SessionUsage();

  private previewCalls(id?: string): number {
    const rows = id && this.deps.runtimeUsage?.()[id];
    return rows ? this.usage.read(rows).calls : 0;
  }

  budget(now: Date = this.now()): BudgetStatus {
    this.store.refresh();
    const s = this.store.state;
    // 夜检落盘后还会立即对账，此时 liveChecks 与已保存的检查有短暂重叠。
    const live = this.liveChecks ? [...this.liveChecks.values()].filter(c => !s.checks.some(saved => saved.id === c.id)) : [];
    const runs = (this.deps.errorStats?.store?.state as { runs?: Array<{ date?: string; startedAt?: string; costUsd?: number }> } | undefined)?.runs ?? [];
    let extraSessions: Array<{ at: string; sessionId?: string }> = [];
    try { extraSessions = this.memoryAlignment?.sessions() ?? []; } catch { /* 读不到就不算 */ }
    const rows = this.deps.runtimeUsage?.();
    let sessionUsd = 0;
    if (rows) {
      const date = beijingDateKey(now);
      const ids = new Set<string>();
      const models = new Map<string, string>();
      for (const f of s.findings) {
        for (const t of f.tasks) if (isSessionTask(t) && t.ref) ids.add(t.ref);
        for (const id of [f.uiPreview?.sessionId, f.uiAcceptance?.sessionId, f.uiAcceptance?.fixSessionId]) if (id) ids.add(id);
        for (const d of f.doctors ?? []) if (d.sessionId) models.set(d.sessionId, d.model ?? d.requestedModel ?? "");
      }
      for (const x of extraSessions) if (x.sessionId) ids.add(x.sessionId);
      for (const id of ids) {
        const list = rows[id];
        if (list) sessionUsd += this.usage.read(list, models.get(id)).byDate.get(date) ?? 0;
      }
    }
    return budgetStatus({ now, sessionUsd, settings: s.settings.budget, checks: [...s.checks, ...live], errorStatsRuns: runs, findings: s.findings, ledger: s.budgetLedger, ...(extraSessions.length ? { extraSessions } : {}) });
  }

  /**
   * 记忆对齐（docs/requirements/memory-alignment）挂进自愈：它开的会话计入每日会话名额、模型花费记进零散花费，
   * 结果在日报里占一句。记忆对齐在记忆服务里建，晚于自愈，所以建好后再接上。
   */
  private memoryAlignment: { sessions: () => Array<{ at: string; sessionId?: string }>; reportLine: (fromMs: number, toMs: number) => string | undefined } | undefined;
  attachMemoryAlignment(hook: { sessions: () => Array<{ at: string; sessionId?: string }>; reportLine: (fromMs: number, toMs: number) => string | undefined }): void { this.memoryAlignment = hook; }
  /** 自愈之外共用预算的模型花费（记忆对齐） */
  recordExtraSpend(usd: number): void { this.spendExtra(usd); }

  budgetSettings(): BudgetSettings { this.store.refresh(); return normalizeBudget(this.store.state.settings.budget); }

  setBudgetSettings(patch: Partial<BudgetSettings>): BudgetSettings {
    return this.store.mutate((s) => { const next = normalizeBudget({ ...normalizeBudget(s.settings.budget), ...patch }); s.settings.budget = next; return next; });
  }

  private spendExtra(usd: number): void {
    if (!(usd > 0)) return;
    this.store.mutate((s) => { s.budgetLedger = addToLedger(s.budgetLedger, beijingDateKey(this.now()), { usd }); });
  }

  /** interrupt 只表示已发出请求。停止中、状态未知、找不到绑定，都不能作为补做凭据。 */
  private async stopped(id: string): Promise<boolean> {
    let out = this.deps.inspectSession(id);
    if (out?.active) {
      try { await this.deps.interruptSession?.(id); }
      catch (e) { this.deps.log?.(`中断自愈会话 ${id} 失败：${(e as Error).message}`); return false; }
      out = this.deps.inspectSession(id);
    }
    return this.confirmedStopped(id, out);
  }

  private confirmedStopped(id: string, out = this.deps.inspectSession(id)): boolean {
    if (!out || out.active || !["cancelled", "completed", "failed", "interrupted"].includes(out.lastTurn ?? "")) return false;
    if (out.lastTurn === "interrupted" && this.deps.cancelResume) {
      try { this.deps.cancelResume(id); }
      catch (e) { this.deps.log?.(`取消自动续聊失败：${(e as Error).message}`); return false; }
      return this.deps.inspectSession(id)?.active === false;
    }
    return true;
  }

  /** 每次 runtime 上报用量时检查，定时对账兜底。只处理自愈登记的内部会话。 */
  async enforceSessionBudget(changedId?: string): Promise<void> {
    if (!this.deps.runtimeUsage || !this.deps.interruptSession) return;
    this.store.refresh();
    const active = this.deps.activeSessions?.();
    if (changedId && active && !active.has(changedId)) return;
    const findings = this.store.state.findings;
    const running = new Map<string, Finding>();
    for (const f of findings) {
      const task = f.result === "fixing" ? [...f.tasks].reverse().find(t => t.type === "session") : undefined;
      const ids = [
        f.result === "fixing" && task?.label !== REVERT_LABEL && task?.ref,
        f.uiPreview?.status === "generating" && f.uiPreview.sessionId,
        f.uiAcceptance?.status === "generating" && f.uiAcceptance.sessionId
      ];
      for (const id of ids) if (id && (!active || active.has(id))) running.set(id, f);
    }
    const aligned: string[] = [];
    try {
      for (const x of this.memoryAlignment?.sessions() ?? []) if (x.sessionId && active?.has(x.sessionId)) aligned.push(x.sessionId);
    } catch (e) { this.deps.log?.(`读取记忆对齐会话失败：${(e as Error).message}`); }
    if (!running.size && !aligned.length) return;
    if (changedId && !running.has(changedId) && !aligned.includes(changedId)) return;
    const exhausted = !this.moneyLeft();
    const stops: Promise<boolean>[] = [];
    for (const [id, f] of running) {
      const preview = f.uiPreview?.status === "generating" && f.uiPreview.sessionId === id ? f.uiPreview : undefined;
      const capped = preview && this.previewCalls(id) >= PREVIEW_CALL_LIMIT;
      if (!capped && !exhausted) continue;
      if (!this.deps.inspectSession(id)?.active) continue;
      if (!capped && !f.budgetPause) {
        f.budgetPause = { sessionId: id, at: this.now().toISOString() };
        f.analysis.push("今日模型预算用完，暂停当前任务，预算恢复后接续原会话");
        this.store.mutate(() => undefined);
      }
      stops.push(this.stopped(id));
    }
    if (exhausted) for (const id of aligned) stops.push(this.stopped(id));
    await Promise.all(stops);
  }

  private async resumeBudgetPause(f: Finding): Promise<boolean> {
    const pause = f.budgetPause!;
    if (f.parentId || f.result === "no-fix" || f.result === "fixed") {
      delete f.budgetPause;
      return true;
    }
    const out = this.deps.inspectSession(pause.sessionId, { fresh: requiresDeployConfirm(f) || f.source === "ui" });
    if (!out || out.active || !out.lastTurn || out.lastTurn === "unknown") return false;
    const overCap = f.uiPreview?.sessionId === pause.sessionId && this.previewCalls(pause.sessionId) >= PREVIEW_CALL_LIMIT;
    if (out.lastTurn !== "completed" && !out.gone && !overCap) {
      if (!this.moneyLeft() || !this.deps.sendToSession) return false;
      const task = [...f.tasks].reverse().find(t => t.type === "session");
      if (task?.ref === pause.sessionId && task.label === DEPLOYING_LABEL && !out.merged && this.holdForConfirmation(f, task, out)) {
        delete f.budgetPause;
        return true;
      }
      try {
        await this.deps.sendToSession(pause.sessionId, "自愈模型预算已恢复。接着完成上一轮因预算暂停的任务，沿用已有工作、截图和回执，不重复已完成的步骤，原有权限和限制不变。", { key: `self-heal-resume-${pause.sessionId}-${Date.parse(pause.at)}` });
      } catch (e) { this.deps.log?.(`自愈预算恢复接续失败：${(e as Error).message}`); return false; }
      const elapsed = Math.max(0, this.now().getTime() - Date.parse(pause.at));
      for (const evidence of [f.uiPreview, f.uiAcceptance]) {
        if (evidence?.sessionId === pause.sessionId) evidence.pausedMs = (evidence.pausedMs ?? 0) + elapsed;
      }
      if (task?.ref === pause.sessionId && f.result === "fixing") {
        const timer = task.label === DEPLOYING_LABEL ? deployNotices(f).at(-1) ?? task : task;
        timer.pausedMs = (timer.pausedMs ?? 0) + elapsed;
      }
      f.analysis.push("预算已恢复，已在原会话接续");
    }
    delete f.budgetPause;
    return true;
  }

  private moneyLeft(): boolean { return this.budget().usd.left > 0; }
  private sessionsLeft(): number { return this.budget().sessions.left; }

  /** 预算用完：排到明天自动接着处理（不交人）；当天第一次时发一条轻量通知。 */
  private deferForBudget(f: Finding, what: "money" | "sessions" | "quota", check?: Check): void {
    const b = this.budget();
    const why = what === "money" ? "今天的模型预算用完了" : what === "quota" ? "订阅额度快用到给你留出的那部分了" : "今天的修复会话名额用完了";
    this.store.setResult(f, "awaiting-human", `${QUEUE_PREFIX}${this.humanApproved(f) ? "你已批准，" : ""}${why}（${budgetLine(b)}），明天自动接着处理`);
    if (check) roiTally(check).deferred++;
    const first = !(this.store.state.budgetLedger ?? []).find((d) => d.date === b.date)?.exhaustedNoticeAt;
    this.store.mutate((s) => {
      s.budgetLedger = addToLedger(s.budgetLedger, b.date, { deferred: 1 });
      const day = s.budgetLedger.find((d) => d.date === b.date)!;
      day.exhaustedNoticeAt ??= this.now().toISOString();
    });
    if (first) this.deps.notify({ id: `self-heal:budget:${b.date}`, title: "自愈今天的预算用完了", body: `${why}（${budgetLine(b)}）。剩下的问题排到明天自动处理，不用你操心；想放宽可以在自愈页调预算。` });
  }

  /** 缓存证据每次巡检都会重新投递。缺少合格证据时不能从旧队列绕过筛选，已有人工授权仍保留。 */
  private needsCacheEvidence(f: Finding): boolean {
    return f.source === "cache" && !!this.deps.cacheAlerts && !this.humanApproved(f);
  }

  /**
   * 夜检里平台自己接着处理的结论（上游不一定再投候选）：
   * - 排到下一轮的（会话 / 模型预算用完、名额满、评审模型暂不可用、没判出改动类别）；
   * - 2026-12-18 规则上线后的第一晚：「等你决定」里的旧积压（不是界面方案、不是等确认部署、不是效果观察按约定交人的）
   *   全部按新规则重新处理一遍，安全红线的也重判（红线现在认得「不放宽」这类否定写法），不设条数上限（预算照样卡，超了排到明天）。
   * 同一晚已经由候选处理过的不重复；排队的一晚最多接 CARRY_OVER_MAX 条，按收益从高到低。
   */
  private carryOver(handled: ReadonlySet<string>): Finding[] {
    const migrate = !this.store.state.autonomyMigratedV2At;
    const byRoi = (a: Finding, b: Finding) => (b.roi?.roi ?? b.roi?.benefit ?? 0) - (a.roi?.roi ?? a.roi?.benefit ?? 0) || (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0);
    const base = this.store.state.findings
      .filter((f) => !f.parentId && !this.needsCacheEvidence(f) && !handled.has(`${f.board}\u0001${f.key}`) && f.result === "awaiting-human" && !awaitingDeploy(f)
        && !(f.source === "ui" && f.uiPreview && f.uiPreview.status !== "pending"));
    const queued = base.filter(isQueued).sort(byRoi).slice(0, CARRY_OVER_MAX);
    const legacy = migrate ? base.filter((f) => !isQueued(f) && f.source !== "ui" && !f.resultReason.startsWith(WATCH_ASK_HUMAN)).sort(byRoi) : [];
    return [...queued, ...legacy];
  }

  /**
   * 等待中的结论（待审 / 失败）也补一次分析账：这类结论上游可能不再投递（P3），没有收益就没法排 ROI，人只能一条条读。
   * 顺手从链路数据补影响面（老结论大多没有次数）；收益太小的直接判不修（同一个「丢掉」口径）。
   */
  private async assessWaiting(now: Date, budget: RunBudget, checkOf: (board: BoardId) => Check): Promise<void> {
    const { store } = this.deps;
    const trace = this.deps.traceFindings();
    const waiting = store.state.findings
      .filter((f) => !f.parentId && !this.needsCacheEvidence(f) && !f.proposalOnly && f.source !== "ui" && (f.result === "awaiting-human" || f.result === "failed") && !awaitingDeploy(f)
        && !f.resultReason.startsWith(QUEUE_PREFIX) && roiStale(f.roi, f.impact, now))
      .sort((a, b) => (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0));
    for (const f of waiting) {
      if (budget.analyses <= 0 || !this.moneyLeft()) return;
      if (!f.impact) {
        // 老结论没有影响面：用链路里同名指纹的次数补上（补完整条结论才排得动）
        const keys = [f.key, ...(f.members ?? [])];
        const hits = trace.filter((t) => keys.includes(t.fingerprint));
        if (hits.length) {
          const seen = hits.map((t) => t.lastSeen).sort();
          store.touchImpact(f, { occurrences: hits.reduce((n, t) => n + t.occurrences, 0), firstSeen: seen[0]!, lastSeen: seen.at(-1)! });
          f.analysis.push(`影响面从链路数据补齐：${hits.length} 个指纹共 ${hits.reduce((n, t) => n + t.occurrences, 0)} 次`);
        }
      }
      const check = checkOf(f.board);
      const tally = roiTally(check);
      budget.analyses--;
      const judged = await judgeLoss(this.deps.port, store.boardSettings(f.board), { title: f.title, conclusion: f.conclusion, analysis: f.analysis, ...(f.impact ? { impact: f.impact } : {}) }, this.now);
      check.costUsd = round6(check.costUsd + judged.costUsd);
      tally.judged++; tally.fresh++;
      if (judged.doctor) (f.doctors ??= []).push(judged.doctor);
      if (!judged.ok) { f.analysis.push(`没能判收益（${clip(judged.error, 120)}）`); continue; }
      const occ = Math.max(1, f.impact?.occurrences ?? 0);
      const entry: RoiEntry = {
        lossTier: judged.value.lossTier, lossReason: judged.value.reason,
        occurrences: occ, baseOccurrences: occ, benefit: benefitOf(f.impact, judged.value.lossTier),
        at: this.now().toISOString(), model: judged.model
      };
      f.roi = entry;
      f.analysis.push(`分析账（等待中的结论也补算）：${roiText(entry)}（单次损耗${LOSS_LABEL[entry.lossTier]}：${entry.lossReason}）`);
      if ((f.impact?.occurrences ?? 0) > 0 && entry.benefit < ROI_MIN_BENEFIT) {
        tally.dropped++;
        store.setResult(f, "no-fix", `收益太小，不值得专门修：${roiText(entry)}。满 14 天或次数翻倍会重新评估`);
      }
    }
    if (waiting.length) store.mutate(() => undefined);
  }

  /**
   * 跨板块同源归并（候选级）：同一次窗口里的传输层报错，不论哪个板块、哪种类型，合成一条候选。
   * 只并「有首末次时间 + 传输层类型」的候选；其余候选原样返回。
   */
  private mergeIncidentItems(items: IntakeItem[]): IntakeItem[] {
    const clusters = incidentClusters(items, (i) => ({
      board: i.board, type: transportTypeOfKey(i.key),
      ...(i.impact?.firstSeen ? { start: Date.parse(i.impact.firstSeen) } : {}),
      ...(i.impact?.lastSeen ? { end: Date.parse(i.impact.lastSeen) } : {})
    }));
    const used = new Set<IntakeItem>();
    const merged: IntakeItem[] = [];
    for (const c of clusters) {
      // 一个板块、一种类型的不算跨源（那是原来的簇键该管的）
      if (c.items.length < 2) continue;
      const boards = new Set(c.items.map((i) => i.board));
      const types = new Set(c.items.map((i) => transportTypeOfKey(i.key)));
      if (boards.size < 2 && types.size < 2) continue;
      c.items.forEach((i) => used.add(i));
      merged.push(this.incidentItem(c.items, c.at));
    }
    return [...items.filter((i) => !used.has(i)), ...merged];
  }

  private incidentItem(items: IntakeItem[], atMs: number): IntakeItem {
    const base = [...items].sort((a, b) => (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0))[0]!;
    const types = [...new Set(items.map((i) => transportTypeOfKey(i.key)).filter((t): t is NonNullable<typeof t> => !!t))];
    const byBoard = new Map<BoardId, number>();
    for (const i of items) byBoard.set(i.board, (byBoard.get(i.board) ?? 0) + (i.impact?.occurrences ?? 0));
    const title = incidentTitle(new Set(items.map((i) => i.board)).size, types.length, items.length);
    const impacts = items.map((i) => i.impact).filter((x): x is NonNullable<typeof x> => !!x);
    const first = impacts.map((x) => x.firstSeen).filter((x): x is string => !!x).sort()[0];
    const last = impacts.map((x) => x.lastSeen).filter((x): x is string => !!x).sort().at(-1);
    const when = new Date(atMs).toISOString().slice(5, 16).replace("T", " ");
    return {
      ...base,
      ...(items.some(requiresDeployConfirm) ? { requireDeployConfirm: true } : {}),
      key: incidentKey(atMs),
      members: [...new Set(items.flatMap((i) => [i.key, ...(i.members ?? [])]))].slice(0, 200),
      title,
      impact: {
        occurrences: impacts.reduce((n, x) => n + x.occurrences, 0),
        ...(first ? { firstSeen: first } : {}), ...(last ? { lastSeen: last } : {})
      },
      reason: `${when} 前后 ${[...byBoard.keys()].map((b) => boardById(b)?.name ?? b).join("、")} 同时出现 ${types.join("、")}：一次部署切换就能同时解释这些报错`,
      plan: { ...base.plan, title },
      analysis: [
        `跨板块同源：一次窗口里 ${[...byBoard.entries()].map(([b, n]) => `${boardById(b)?.name ?? b} ${n} 次`).join("，")}；类型 ${types.join("、")}`,
        ...items.flatMap((i) => i.analysis.slice(0, 2).map((line) => `（${boardById(i.board)?.name ?? i.board}）${line}`)).slice(0, 8)
      ],
      ...(items.some((i) => i.refs?.length) ? { refs: [...new Map(items.flatMap((i) => i.refs ?? []).map((r) => [`${r.type}:${r.label}`, r])).values()] } : {})
    };
  }

  /** 频次变了：收益和 ROI 跟着重算（损耗档不重问模型，省一倍钱）。 */
  private revalue(f: Finding, opts: { updateBaseline?: boolean } = {}): void {
    if (!f.roi) return;
    const occurrences = Math.max(1, f.impact?.occurrences ?? 0);
    const benefit = occurrences * f.roi.lossTier;
    const baseOccurrences = opts.updateBaseline ? occurrences : (f.roi.baseOccurrences ?? f.roi.occurrences);
    if (f.roi.occurrences === occurrences && f.roi.benefit === benefit && f.roi.baseOccurrences === baseOccurrences) return;
    f.roi = { ...f.roi, occurrences, baseOccurrences, benefit, ...(f.roi.costTier !== undefined ? { roi: roiOf(benefit, f.roi.costTier) } : {}) };
  }

  private setCost(f: Finding, costTier: CostTier, costReason: string): void {
    if (!f.roi) return;
    f.roi = { ...f.roi, costTier, costReason, roi: roiOf(f.roi.benefit, costTier) };
    f.analysis.push(`分析账：${roiText(f.roi)}`);
  }

  /**
   * 开修复会话。启动失败记为「处理失败」（不是「等你审核」）：这样它会进入失败计数，
   * 下一轮夜检按上限重试，超过上限才真正交给人；否则一条启动失败就悄悄变成一个人工待办。
   */
  /**
   * 文档类经验升级的起草会话：不和修复抢 ROI 名额，每晚最多 MAX_AUTO_DOC_PROMOTE_PER_RUN 个（按影响次数从多到少）。
   * 没排上的保持「待你决定」（dispose 里已经记好），人随时可以自己批准。
   */
  private async launchDocPromotions(requests: LaunchRequest[], origin: NonNullable<Finding["notifyOrigin"]>): Promise<string[]> {
    const lane = requests.filter((r) => r.lane === "doc-promote")
      .sort((a, b) => (b.finding.impact?.occurrences ?? 0) - (a.finding.impact?.occurrences ?? 0) || a.finding.id.localeCompare(b.finding.id));
    const started: string[] = [];
    for (const r of lane) {
      if (started.length >= MAX_AUTO_DOC_PROMOTE_PER_RUN) break;
      if (this.deps.maxAutoFix === undefined && this.sessionsLeft() <= 0) { this.deferForBudget(r.finding, "sessions", r.check); continue; }
      if (await this.launch(r.finding, r.plan, r.mode, r.why, origin)) started.push(r.finding.id);
    }
    return started;
  }

  /**
   * 经验升级提议的结果：在自愈里记成「已修复」（修复提交已合入 main 并上线）就给出那一刻，
   * 错误统计用它核对升级上线后同类问题降没降（error-stats/promote.ts 的 promotionEffect）。
   */
  promotionOutcome(fingerprint: string): { fixedAt: string } | undefined {
    const f = this.store.state.findings.find((x) => x.key === promoteKey(fingerprint) && !x.parentId);
    if (!f || f.result !== "fixed") return undefined;
    // 最后一段连续「已修复」里最早的那条：之后只改原因文字不算重新上线
    let at = f.updatedAt;
    for (let i = f.history.length - 1; i >= 0 && f.history[i]!.result === "fixed"; i--) at = f.history[i]!.at;
    return { fixedAt: at };
  }

  private async launch(finding: Finding, plan: Plan, mode: FixMode, why: string, origin: NonNullable<Finding["notifyOrigin"]> = "nightly"): Promise<boolean> {
    if (!this.moneyLeft()) { this.deferForBudget(finding, "money"); return false; }
    const separate = requiresDeployConfirm(finding);
    if (finding.source === "ui") {
      mode = "confirm";
      if (finding.autonomy) delete finding.autonomy.acceptance;
    }
    if (separate) {
      mode = "confirm";
      why = origin === "human" ? "你批准修复，部署仍需单独确认" : "自动修复，部署前需单独确认";
    }
    try {
      const launched = await this.deps.launchFix({ findingId: finding.id, attempt: finding.tasks.filter((t) => t.type === "session").length + 1, board: finding.board, title: `自愈：${clip(plan.title, 30)}`, prompt: fixPrompt(finding, plan, mode), quotaCeilingPct: this.budget().quotaCeilingPct });
      const { sessionId } = launched;
      (finding.doctors ??= []).push({ stage: "execution", name: "修复执行医生", runtime: launched.runtime ?? "unknown", model: launched.model, requestedModel: launched.requestedModel, effort: launched.effort, sessionId, startedAt: this.now().toISOString(), status: "running" });
      delete finding.transientFailures; delete finding.retryMode; // 起来了：暂时性失败的计数清零
      finding.notifyOrigin = origin;
      delete finding.deployBlockedSession;
      if (finding.autonomy) delete finding.autonomy.autoDeployed;
      this.store.addTask(finding, { type: "session", label: mode === "gated" ? GATED_LABEL : !separate && this.humanApproved(finding) ? "修复会话（批准后自动上线）" : "修复会话（修完等你确认部署）", ref: sessionId, href: `#/rt/${sessionId}`, status: "running" });
      this.store.setResult(finding, "fixing", `${why}；修复会话已开始`);
      finding.analysis.push(separate ? "处置：修复提交后等你单独确认部署。"
        : mode === "gated"
        ? "处置：自动开修复会话；提交后平台按实际改动核对（安全红线 / 文件数 / 核心路径 / 样式 / 回归测试 / 反向验证），通过就自动上线；超出范围的请 AI 再看实际改动，测试不够的退回补一次，仍不行就放下（分支保留）。"
        : finding.proposalOnly && finding.promoteTo === "doc" && origin !== "human"
          ? "处置：文档类经验升级，只改文档、可回退，自动开会话起草；提交后核对只改了文档就自动上线，改到别的文件等你确认。"
          : finding.source === "ui"
            ? "处置：界面方案已批准，修完按实际截图再请 AI 验收，一致认可就自动上线，拿不准等你确认。"
            : this.humanApproved(finding) ? "处置：你已批准完整处理，修复提交后平台接续部署和验收。" : "处置：自动开修复会话，修完提交后不自动部署，等你确认部署。");
      return true;
    } catch (e) {
      const message = (e as Error).message;
      // 订阅额度到了给用户留出的那部分：不是失败，排到明天
      if (message.includes(QUOTA_RESERVE_MARK)) { this.deferForBudget(finding, "quota"); return false; }
      const kind = classifyFailure(message);
      if (isTransient(kind)) {
        // 额度 / 服务暂时不可用：不是方案的问题，不占「改不好」的 2 次名额，之后每晚自动重试
        finding.transientFailures = (finding.transientFailures ?? 0) + 1;
        finding.retryMode = mode;
        this.store.setResult(finding, "failed", `没能启动修复会话（${KIND_LABEL[kind]}，连续第 ${finding.transientFailures} 次，之后自动重试）：${clip(message, 160)}`);
      } else {
        finding.failedAttempts = (finding.failedAttempts ?? 0) + 1;
        finding.retryMode = mode;
        this.store.setResult(finding, "failed", `没能启动修复会话（第 ${finding.failedAttempts} 次）：${clip(message, 160)}`);
      }
      return false;
    }
  }

  /** 这条结论还能不能自动再开会话；不能就给出交给人的原因。两类失败各有各的上限。 */
  private retryBlock(f: Finding): string | undefined {
    if ((f.failedAttempts ?? 0) >= MAX_FAILED_ATTEMPTS) return `之前已经失败 ${f.failedAttempts} 次，不再自动重试`;
    if ((f.transientFailures ?? 0) >= MAX_TRANSIENT_FAILURES) return `连续 ${f.transientFailures} 次因额度 / 服务暂时不可用没能开始修复（不是方案的问题），不再自动重试；恢复后点「批准修复」即可`;
    return undefined;
  }

  /**
   * 因额度 / 服务暂时不可用起不来的结论：不等候选再投一次（链路候选投过就不会再投），每晚直接补开一次。
   * 占当晚的自动修复名额；名额用完明晚接着来。
   */
  private async retryTransient(room: number, skip: Set<string>): Promise<string[]> {
    const started: string[] = [];
    for (const f of this.store.state.findings) {
      if (started.length >= room) break;
      if (f.parentId || this.needsCacheEvidence(f) || f.result !== "failed" || skip.has(f.id) || !f.retryMode) continue;
      // 安全红线的失败等人；其余的失败（额度 / 服务 / 没做成）平台自己重试，次数用完就放下
      if (f.autonomy?.lane === "redline") continue;
      const blocked = this.retryBlock(f);
      if (blocked) { this.abandon(f, blocked); continue; }
      f.analysis.push(f.transientFailures
        ? `自动重试：上次因${f.resultReason.includes("额度") ? "额度 / 限流" : "服务暂时不可用"}没能开始（连续第 ${f.transientFailures} 次）`
        : `自动重试：上次没做成（第 ${f.failedAttempts ?? 0} 次）：${clip(f.resultReason, 80)}`);
      if (await this.launch(f, this.planOf(f), f.retryMode, f.transientFailures ? "额度 / 服务恢复后自动重试" : "上次没做成，自动再试一次", "nightly")) started.push(f.id);
    }
    return started;
  }

  /* ------------------------------ 对账 ------------------------------ */

  private deployCache = new Map<string, DeployRequestLike>();
  /** 读一次部署队列（只读文件，很轻）：之后同步构造页面视图时用。读不到当「没有请求」。 */
  async refreshDeploy(): Promise<void> {
    try { this.deployCache = (await this.deps.deployRequests?.()) ?? new Map(); } catch { this.deployCache = new Map(); }
  }
  /** 页面视图里每条结论多带的部署字段：部署中才有 deploying / deploy。 */
  private deployFields(f: Finding): { deploying?: true; deploy?: DeployView } {
    if (!deployingOf(f)) return {};
    const task = [...f.tasks].reverse().find((t) => t.type === "session");
    return { deploying: true, deploy: deployViewOf(task?.ref ? this.deployCache.get(task.ref) : undefined) };
  }

  /** 修复中的结论：看会话结束了没有、结果如何。人的决定全在自愈里，不再跟待办对账。 */
  /** light：页面请求顺带对账时用，跳过要调模型的 AI 评审和日报（交给 5 分钟一次的后台对账），页面不被拖慢。 */
  async reconcile(opts: { collectNotes?: Array<{ id: string; text: string }>; light?: boolean } = {}): Promise<number> {
    // 5 分钟一轮 + 手动触发可能重叠：改动核对后要往会话里发消息，不能发两遍
    if (this.reconciling) return 0;
    this.reconciling = true;
    try {
      const { store } = this.deps;
      store.refresh();
      let changed = 0;
      const now = this.now();
      await this.enforceSessionBudget();
      for (const f of store.state.findings) {
        if (f.budgetPause) {
          if (!opts.light && await this.resumeBudgetPause(f)) changed++;
          continue;
        }
        if (!f.parentId && isQueued(f) && this.humanApproved(f)) {
          if (this.moneyLeft() && this.sessionsLeft() > 0) { await this.launch(f, this.planOf(f), "confirm", "你已批准，排队接续", "human"); changed++; }
          continue;
        }
        if (f.source === "ui" && !f.parentId && f.result === "awaiting-human" && f.uiPreview?.status === "pending" && /ENOENT|no such file|worktree.*(?:清理|不存在)/.test(f.uiPreview.error ?? "")) {
          const reason = f.uiPreview.sessionId ? this.deps.inspectSession(f.uiPreview.sessionId)?.previewFailureReason : undefined;
          if (reason && reason !== f.uiPreview.error) { this.uiPreviewPending(f, reason); changed++; }
        }
        // 旧规则留下、停在「等你决定」的「对比图待补」：平台自己补做或放下
        if (!opts.light && f.source === "ui" && !f.parentId && f.result === "awaiting-human" && !isQueued(f) && f.autonomy?.review !== "no" && f.autonomy?.lane !== "redline" && f.uiPreview?.status === "pending" && !f.tasks.some((t) => t.type === "session" || t.type === "commit")) {
          changed += (await this.settleStaleUiPreview(f)) ? 1 : 0;
          continue;
        }
        if (f.source === "ui" && !f.parentId && f.result === "evaluating" && f.uiPreview?.status === "generating") changed += (await this.reconcileUiPreview(f, opts.light)) ? 1 : 0;
        else if (f.result === "fixing") changed += (await this.reconcileFixing(f, now, opts.collectNotes)) ? 1 : 0;
        // 人批准后修完提交、又在会话里部署上线了：不能一直停在「等你确认部署」
        else if (f.result === "awaiting-human") changed += this.reconcileDeployed(f, opts.collectNotes) ? 1 : 0;
        // 会话当时被中断、被记成「不需要改动」，之后自动续跑才写出提交：回头改正
        else if (f.result === "no-fix" && RESTORABLE_REASON.test(f.resultReason) && f.tasks.some((t) => t.type === "session")) changed += this.reconcileLateCommit(f, now, opts.collectNotes) ? 1 : 0;
        if (f.source === "ui" && !f.parentId && awaitingDeploy(f)) changed += await this.reconcileUiAcceptance(f, opts.light) ? 1 : 0;
        // 自治：预审通过且对比图齐才开修；AI 放行的修复截图齐了请 AI 验收（一致认可自动上线）
        if (!opts.light && f.source === "ui" && !f.parentId && f.result === "awaiting-human" && !awaitingDeploy(f)) changed += (await this.reconcileUiReview(f)) ? 1 : 0;
        if (!opts.light && f.source === "ui" && !f.parentId && awaitingDeploy(f)) changed += (await this.reconcileUiAutoDeploy(f)) ? 1 : 0;
        if (!f.parentId && this.canContinueAfterApproval(f)) {
          try { await this.confirmDeploy(f.id); changed++; }
          catch (e) { if (!(e instanceof SelfHealError)) throw e; }
        }
        // 自动上线后 24 小时的兜底监护
        if (!opts.light && f.guard?.status === "watching") changed += (await this.reconcileGuard(f, now)) ? 1 : 0;
        // 观察期上线之前刚修好的：按当时进入已修复的时间补上观察期（超过观察期的老结论不补，说不清它有没有再出现过）
        if (f.result === "fixed" && !f.verify && !f.parentId) changed += this.backfillVerify(f, now) ? 1 : 0;
        if (f.result === "fixed" && f.verify?.status === "observing") changed += this.reconcileVerify(f, now) ? 1 : 0;
      }
      if (changed) store.mutate(() => undefined);
      if (!opts.light) await this.reclaimWorktrees(now);
      // 每晚汇总不再单独发通知（并进日报）；每周「待你决定」汇总并进周一的日报
      if (!opts.collectNotes) { this.flushPendingDigest(); if (!opts.light) await this.flushDailyReport(); }
      return changed;
    } finally { this.reconciling = false; }
  }

  /**
   * 回收已不再需要 worktree 的自愈内部会话（归档并删除目录与分支，保留会话记录）：
   * - UI 预览 / 补验收：截图冻结成 ready、失败/超时回 pending、被重跑替换或拒绝修复后回收；
   * - 主修复会话：已合入上线（fixed）、用户点不修复（reject）、确定无提交的 no-fix、或已被新修复会话替换且无未合并提交时回收；
   * - 明确保护：fixing（含中断等续跑）、awaitingDeploy、generating、reconcileLateCommit 窗内可能续跑/未合入提交、以及任何未合并提交（除非用户明确 reject）。
   */
  private async reclaimWorktrees(now: Date): Promise<void> {
    if (!this.deps.archiveSession) return;
    const findings = this.store.state.findings;
    const protectedIds = new Set<string>();
    const rejectOnlyIds = new Set<string>();
    const nonRejectIds = new Set<string>();
    const candidates = new Set<string>();

    const recordOwner = (sid: string, rejected: boolean) => {
      candidates.add(sid);
      if (rejected) rejectOnlyIds.add(sid);
      else nonRejectIds.add(sid);
    };

    for (const f of findings) {
      const rejected = f.result === "no-fix" && f.resultReason.startsWith("你决定不修复");
      for (const t of f.tasks) {
        if ((t.type === "session" || t.type === "evaluation") && t.ref) recordOwner(t.ref, rejected);
      }
      if (f.uiPreview?.sessionId) recordOwner(f.uiPreview.sessionId, rejected);
      if (f.uiAcceptance?.sessionId) recordOwner(f.uiAcceptance.sessionId, rejected);
      if (f.uiAcceptance?.fixSessionId) recordOwner(f.uiAcceptance.fixSessionId, rejected);

      // 1. 正在生成中的预览 / 补验收会话，必须保留 worktree 等导入截图
      if (f.uiPreview?.status === "generating" && f.uiPreview.sessionId) protectedIds.add(f.uiPreview.sessionId);
      if ((f.uiAcceptance?.status === "generating" || f.uiAcceptance?.waitingForDescription) && f.uiAcceptance.sessionId) protectedIds.add(f.uiAcceptance.sessionId);

      // 2. 主修复会话保护判断（仅最新一条修复会话可能仍需要 worktree）
      const latestFix = [...f.tasks].reverse().find((t) => t.type === "session")?.ref;
      if (!latestFix || rejected) continue;
      if (!f.parentId && (f.result === "fixing" || awaitingDeploy(f))) {
        protectedIds.add(latestFix);
        continue;
      }
      if (f.result === "no-fix" && RESTORABLE_REASON.test(f.resultReason) && now.getTime() - Date.parse(f.updatedAt) <= LATE_COMMIT_WINDOW_MS) {
        const out = this.deps.inspectSession(latestFix);
        // 仅正常 completed 且 0 提交时不再等续跑；中断或已有未合并提交的仍在保护窗内
        if (!out || out.active || out.lastTurn === "interrupted" || (out.commits && !out.merged)) {
          protectedIds.add(latestFix);
        }
      }
    }

    let inspected = 0;
    for (const sid of candidates) {
      if (protectedIds.has(sid)) continue;
      // 逐个候选之间有同步 git 调用：分批让出事件循环，避免待决定页轮询或 5 分钟对账把整个服务卡住
      if (inspected++ > 0 && inspected % 4 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const out = this.deps.inspectSession(sid);
      if (!out || out.active || out.gone) continue;
      // 除用户明确点「不修复」外，永不自动删除仍有未合并提交的分支
      const onlyRejected = rejectOnlyIds.has(sid) && !nonRejectIds.has(sid);
      if (out.commits && !out.merged && !onlyRejected) continue;
      try {
        await this.deps.archiveSession(sid);
      } catch (e) {
        this.deps.log?.(`回收自愈会话 ${sid} worktree 失败：${(e as Error).message}`);
      }
    }
  }

  private backfillVerify(f: Finding, now: Date): boolean {
    const since = [...f.history].reverse().find((h) => h.result === "fixed")?.at ?? f.updatedAt;
    const sinceMs = Date.parse(since);
    if (!Number.isFinite(sinceMs) || now.getTime() - sinceMs >= OBSERVE_MS) return false;
    const commit = [...f.tasks].reverse().find((t) => t.type === "commit")?.ref;
    f.verify = { status: "observing", since, until: new Date(sinceMs + OBSERVE_MS).toISOString(), ...(f.impact?.occurrences !== undefined ? { baseline: f.impact.occurrences } : {}), ...(commit ? { commit } : {}) };
    return true;
  }

  /**
   * 观察期满：期内没再出现 → 已验证。平台直接查得到「上线后又出现」的先不判（等夜检按复发重开），
   * 不能一边看见它又出现，一边写「已验证」。
   */
  private reconcileVerify(f: Finding, now: Date): boolean {
    const v = f.verify;
    if (!v || v.status !== "observing" || now.getTime() < Date.parse(v.until)) return false;
    if (this.evidenceAfterFix(f).recurred) return false;
    const direct = this.directLastSeen(f) !== undefined || isNightlyTestKey(f.key);
    f.verify = { ...v, status: "verified", verifiedAt: now.toISOString(), basis: direct ? `上线后 ${Math.round(OBSERVE_MS / 86_400_000)} 天没有再出现` : `上线后 ${Math.round(OBSERVE_MS / 86_400_000)} 天没有再收到同类报告` };
    return true;
  }

  /** 「修完等你确认部署」的结论：人去会话里部署、合进 main 之后，自动收尾成「已修复」。 */
  private reconcileDeployed(f: Finding, collectNotes?: Array<{ id: string; text: string }>): boolean {
    if (!awaitingDeploy(f)) return false;
    const task = [...f.tasks].reverse().find((t) => t.type === "session");
    if (!task?.ref || task.status !== "done") return false;
    const out = this.deps.inspectSession(task.ref);
    if (!out || out.active || !out.head || !out.merged) return false;
    this.store.addTask(f, { type: "commit", label: `提交 ${out.head.slice(0, 7)}（已合入 main，已上线）`, ref: out.head });
    this.markFixed(f, "修复已合入 main 并上线（部署后自动核对）", out);
    this.emitFindingResult(f, collectNotes);
    return true;
  }

  /**
   * 「按实际改动判定」的修复会话提交后，按实际改动决定怎么处理（2026-12-15 起的自治口径）：
   * - 碰安全红线文件 → 交人确认部署；
   * - 改到看得到的界面（没评审过的）→ 请 AI 做界面 / 流程评审，一致认可才往下走，否则交人；
   * - 文件多 / 碰核心路径（没评审过的）→ 请 AI 看实际改动，认可才往下走，否则放下（分支保留）；
   * - 没带回归测试、或反向验证证明不了修复 → 退回修复会话返工一次，还不行就放下；
   * - 都过了 → 在会话里让它部署（任务改标「自动部署」，结论继续算修复中），上线后 24 小时兜底监护。
   */
  private async gateByDiff(f: Finding, task: Finding["tasks"][number], out: SessionOutcome, collectNotes?: Array<{ id: string; text: string }>): Promise<boolean> {
    const head = out.head ?? "";
    const files = out.files ?? [];
    const red = redlineFiles(files);
    const commitTask = () => { if (!f.tasks.some((t) => t.type === "commit" && t.ref === head)) this.store.addTask(f, { type: "commit", label: `提交 ${head.slice(0, 7)}（未合入 main）`, ref: head }); };
    const toHuman = (reason: string) => { commitTask(); this.store.setResult(f, "awaiting-human", reason); this.emitFindingResult(f, collectNotes); return true; };
    if (red.length) {
      this.setLane(f, { lane: "redline", reason: `改动碰到安全红线文件：${red.slice(0, 4).join("、")}` });
      return toHuman(`修复已完成并提交，但改动碰到安全红线（${clip(red.slice(0, 4).join("、"), 120)}），等你确认部署`);
    }
    let verdict = judgeDiff(files, { ...(f.autonomy?.allowVisible ? { allowVisible: true } : {}), ...(f.autonomy?.allowLarge ? { allowLarge: true } : {}) });
    if (!files.length) return toHuman("修复已提交，但没有读到改动的文件，等你确认部署");
    if (!this.moneyLeft()) return false;
    if (verdict.visible?.length) {
      const review = await this.aiReview(f, this.planOf(f), "ui-flow", undefined, `实际改到的文件：${files.slice(0, 20).join("、")}`);
      if (!review.go) return toHuman(`修复已完成并提交，但改到了用户看得到的界面（${clip(verdict.visible.join("、"), 80)}），几个 AI 意见不一致，等你确认部署`);
      this.approve(f, { allowVisible: true });
      verdict = judgeDiff(files, { allowVisible: true, ...(f.autonomy?.allowLarge ? { allowLarge: true } : {}) });
    }
    if (verdict.tooMany || verdict.core?.length) {
      if (!this.moneyLeft()) return false;
      const review = await this.aiReview(f, this.planOf(f), "diff", undefined, `实际改动文件：${files.slice(0, 30).join("、")}；超出常规范围的原因：${verdict.reasons.join("；")}`);
      if (!review.go) { commitTask(); this.abandon(f, `改动超出自动上线的常规范围（${clip(verdict.reasons.join("；"), 120)}），AI 看过实际改动后没有都认可`, collectNotes); return true; }
      this.approve(f, { allowLarge: true });
      verdict = judgeDiff(files, { allowLarge: true, ...(f.autonomy?.allowVisible ? { allowVisible: true } : {}) });
    }
    if (verdict.noTests) return this.rework(f, task, out, "没有带回归测试：请补一条能复现这个问题的回归测试（改动前的代码上因断言失败、你的提交上通过），跑过后再提交。", collectNotes);
    // 范围合格才值得反向验证；还在跑就先不落任何记录，下一轮对账再来（这里返回 false，不会重复加提交记录）
    const reverse = verdict.tests.length && head && this.deps.reverseCheck ? this.deps.reverseCheck(head) : undefined;
    if (reverse?.state === "pending") return false;
    if (reverse?.state === "done") f.analysis.push(reverse.summary);
    if (reverse?.state === "done" && reverse.blocks) return this.rework(f, task, out, `平台反向验证没能证明修复有效：${reverse.summary}。请改测试或修复，让测试在改动前的代码上因断言失败、在你的提交上通过，再提交。`, collectNotes);
    commitTask();
    if (!verdict.ok) return toHuman(`修复已完成并提交，但改动超出自动上线范围（${clip(verdict.reasons.join("；"), 160)}），等你确认部署`);
    f.analysis.push(`改动核对：通过（${verdict.counted.length} 个非测试文件：${verdict.counted.join("、") || "无"}；回归测试 ${verdict.tests.length} 个），让会话部署。`);
    return this.autoDeploy(f, task, out, collectNotes);
  }

  /** 门禁修复或解决冲突若产生新提交，必须返回自愈重新验收。 */
  isUiFixSession(id: string): boolean {
    this.store.refresh();
    return this.store.state.findings.some(f => f.source === "ui"
      && f.tasks.some(t => t.type === "session" && t.ref === id && t.label !== REVERT_LABEL));
  }

  /** 发送部署、补救和接力前都要核实本次会话的提交。任务标签、通知来源、批准修复都不能替代它。 */
  private holdForConfirmation(f: Finding, task: TaskRef, out: SessionOutcome, collectNotes?: Array<{ id: string; text: string }>): boolean {
    const ui = f.source === "ui";
    if (!ui && !requiresDeployConfirm(f)) return false;
    const confirmed = !out.gone && out.head && task.confirmedDeployHead === out.head && (!out.worktreeHead || out.worktreeHead === out.head);
    if (ui) {
      const valid = !out.gone && !!out.head && out.worktreeHead === out.head && f.uiAcceptance?.head === out.head
        && f.uiAcceptance.baseCommit === out.baseCommit && this.uiAcceptanceComplete(f);
      if (valid && (confirmed || (!requiresDeployConfirm(f) && f.autonomy?.acceptance === "go"
          && task.uiReviewKey === uiReviewKey(f, out) && this.uiImagesComplete(f)))) return false;
      delete task.uiReviewKey;
      if (f.autonomy) f.autonomy.acceptance = "no";
    } else if (confirmed) return false;
    delete task.confirmedDeployHead;
    delete f.deployBlockedSession;
    if (f.autonomy) delete f.autonomy.autoDeployed;
    task.status = "done";
    task.label = "修复会话（修完等你确认部署）";
    if (out.head && [...f.tasks].reverse().find(t => t.type === "commit")?.ref !== out.head) {
      this.store.addTask(f, { type: "commit", label: `提交 ${out.head.slice(0, 7)}（未合入 main）`, ref: out.head });
    }
    this.store.setResult(f, "awaiting-human", ui ? "当前提交没有匹配的截图验收凭据，等你确认部署" : "当前修复提交需要单独批准，等你确认部署");
    this.emitFindingResult(f, collectNotes);
    return true;
  }

  private recordDeployRelay(f: Finding, task: TaskRef, sessionId: string): void {
    delete f.deployBlockedSession;
    task.status = "done";
    this.store.addTask(f, { type: "session", label: DEPLOYING_LABEL, ref: sessionId, status: "running",
      ...(task.uiReviewKey ? { uiReviewKey: task.uiReviewKey } : {}),
      ...(task.confirmedDeployHead ? { confirmedDeployHead: task.confirmedDeployHead } : {}) });
  }

  private async resumeDeployment(f: Finding, task: Finding["tasks"][number], out: SessionOutcome): Promise<void> {
    if (this.holdForConfirmation(f, task, out)) return;
    try {
      const next = await this.deps.resumeDeploy!(task.ref!, out.files ?? [], {
        by: task.confirmedDeployHead || (!task.uiReviewKey && f.notifyOrigin === "human") ? "human" : "auto", head: out.head,
        ...(task.uiReviewKey ? { uiReviewed: true } : {}), quotaCeilingPct: this.budget().quotaCeilingPct
      });
      this.recordDeployRelay(f, task, next.sessionId);
      this.store.addTask(f, { type: "notice", label: `${DEPLOY_NOTICE}（原运行时不可用，接力部署）` });
      this.store.setResult(f, "fixing", "原部署运行时不可用，已切换可用模型接力原工作区和提交");
    } catch (e) {
      task.status = "interrupted";
      this.store.setResult(f, "fixing", `部署运行时不可用，等待可用模型恢复：${clip((e as Error).message, 160)}`);
    }
  }

  /** RT_PROFILE 在发送产生副作用前抛出；忙碌、权限、身份冲突等错误保持原处理。 */
  private async sendDeployment(f: Finding, task: Finding["tasks"][number], out: SessionOutcome, opts: { attempt: number; by: "auto" | "human"; head?: string; retryReason?: string }): Promise<void> {
    if (this.holdForConfirmation(f, task, out)) return;
    try {
      await this.deps.requestDeploy!(task.ref!, out.files ?? [], task.confirmedDeployHead ? { ...opts, head: task.confirmedDeployHead, by: "human" }
        : task.uiReviewKey ? { ...opts, uiReviewed: true } : opts);
      delete f.deployBlockedSession;
    } catch (e) {
      if ((e as { code?: string }).code !== "RT_PROFILE" || !this.deps.resumeDeploy) throw e;
      f.deployBlockedSession = task.ref!;
      this.store.mutate(() => undefined);
      await this.resumeDeployment(f, task, out);
      this.store.mutate(() => undefined);
    }
  }

  private async autoDeploy(f: Finding, task: Finding["tasks"][number], out: SessionOutcome, collectNotes?: Array<{ id: string; text: string }>): Promise<boolean> {
    if (this.holdForConfirmation(f, task, out, collectNotes)) return true;
    if (!this.moneyLeft()) return false;
    if (!this.deps.requestDeploy) {
      this.store.setResult(f, "awaiting-human", "修复已提交，改动核对通过，但没有自动部署的通道，等你确认部署");
      this.emitFindingResult(f, collectNotes);
      return true;
    }
    // 先落标签再发消息：发送期间别的对账看到的是「自动部署中」，不会重复核对
    const attempt = deployNotices(f).length + 1;
    this.store.addTask(f, { type: "notice", label: `${DEPLOY_NOTICE}（第 ${attempt} 次，改动核对通过）` });
    task.label = DEPLOYING_LABEL; task.status = "running";
    f.autonomy = { ...(f.autonomy ?? { lane: "auto", reason: "" }), autoDeployed: true };
    this.store.setResult(f, "fixing", "改动核对通过，已让修复会话部署上线");
    try {
      await this.sendDeployment(f, task, out, { attempt, by: "auto", head: out.head });
    } catch (e) {
      task.status = "done";
      this.store.setResult(f, "awaiting-human", `改动核对通过，但没能让会话去部署：${clip((e as Error).message, 120)}，等你确认部署`);
      this.emitFindingResult(f, collectNotes);
    }
    return true;
  }

  /** 提交不够格（没测试 / 反向验证没证明）：退回修复会话返工一次；没有返工通道或已经返工过，就放下这次修复。 */
  private async rework(f: Finding, task: Finding["tasks"][number], out: SessionOutcome, reason: string, collectNotes?: Array<{ id: string; text: string }>): Promise<boolean> {
    const head = out.head ?? "";
    if (!this.moneyLeft()) return false;
    const done = f.reworks ?? [];
    if (!f.tasks.some((t) => t.type === "commit" && t.ref === head)) this.store.addTask(f, { type: "commit", label: `提交 ${head.slice(0, 7)}（未合入 main）`, ref: head });
    if (done.length >= MAX_REWORKS || !this.deps.sendToSession || !task.ref || done.some((r) => r.head === head)) {
      this.abandon(f, `${clip(reason, 120)}${done.length ? `（已退回返工 ${done.length} 次仍没过）` : ""}`, collectNotes);
      return true;
    }
    f.reworks = [...done, { at: this.now().toISOString(), head, reason: clip(reason, 200) }];
    this.store.addTask(f, { type: "notice", label: `退回返工（第 ${f.reworks.length} 次）` });
    task.status = "running";
    this.store.setResult(f, "fixing", `提交还不够格，已退回修复会话返工（第 ${f.reworks.length} 次）：${clip(reason, 100)}`);
    try {
      await this.deps.sendToSession(task.ref, reworkPrompt(reason), { key: `self-heal-rework-${task.ref}-${f.reworks.length}` });
    } catch (e) {
      task.status = "done";
      this.abandon(f, `没能退回返工：${clip((e as Error).message, 100)}`, collectNotes);
    }
    return true;
  }

  /** 记成已修复；没经人确认就自动上线的，同时开始 24 小时兜底监护。 */
  private markFixed(f: Finding, reason: string, out?: SessionOutcome): void {
    this.store.setResult(f, "fixed", reason);
    if (!f.autonomy?.autoDeployed || requiresDeployConfirm(f) || f.guard?.status === "reverting") {
      if (f.guard?.status === "watching") { f.guard.status = "cleared"; f.guard.at = this.now().toISOString(); }
      return;
    }
    const since = this.now();
    f.guard = {
      status: "watching", since: since.toISOString(), until: new Date(since.getTime() + GUARD_MS).toISOString(), files: [...(out?.files ?? [])].slice(0, 60),
      ...(out?.baseCommit ? { base: out.baseCommit } : {}), ...(out?.head ? { head: out.head } : {})
    };
    f.analysis.push(`自动上线：监护 24 小时。宽限期后，同一新异常的栈顶命中改动文件至少 ${GUARD_MIN_ERRORS} 次才自动撤回。`);
  }

  private guardHits(f: Finding, now: Date, traces = this.deps.traceFindings()) {
    const g = f.guard!;
    return regressionSignals({
      sinceMs: Date.parse(g.since), nowMs: now.getTime(), files: g.files, ownKeys: [f.key, ...(f.members ?? [])],
      traces,
      others: this.store.state.findings.flatMap(other => other.id !== f.id && other.guard ? [other.guard] : [])
    });
  }

  private guardCurrent(f: Finding, now: Date): boolean {
    const g = f.guard!;
    return f.result === "fixed" && !f.parentId && !!f.autonomy?.autoDeployed && !requiresDeployConfirm(f)
      && (!f.verify?.commit || !g.head || f.verify.commit === g.head) && now.getTime() < Date.parse(g.until);
  }

  /**
   * 自动上线后的兜底监护：24 小时内同一新增线上异常直接命中改动文件且够数，才开撤回会话（不受会话预算限制，但照常计数）；
   * 期满没事记「监护结束」。撤回上线后结论排到下一轮换个思路重修。
   */
  private async reconcileGuard(f: Finding, now: Date): Promise<boolean> {
    const g = f.guard!;
    if (!this.guardCurrent(f, now)) { g.status = "cleared"; g.at = now.toISOString(); return true; }
    const hits = this.guardHits(f, now);
    if (!hits.length) return false;
    g.fingerprints = hits.map(h => h.fingerprint);
    if (!g.base || !g.head) {
      g.status = "revert-failed"; g.at = now.toISOString(); g.reason = hits.map((h) => h.reason).join("；");
      this.store.setResult(f, "awaiting-human", `自动上线后出现了和这次改动有关的新报错（${clip(g.reason, 160)}），但找不到修复的起止提交，没法自动撤回，请看一下`);
      return true;
    }
    g.reason = hits.slice(0, 3).map((h) => h.reason).join("；");
    g.at = now.toISOString();
    try {
      const launched = await this.deps.launchFix({ findingId: f.id, purpose: "revert", attempt: (f.tasks.filter((t) => t.label === REVERT_LABEL).length + 1), board: f.board, title: `撤回自愈修复：${clip(f.title, 26)}`, prompt: revertPrompt(f, g.base, g.head, g.reason) });
      g.status = "reverting";
      this.store.addTask(f, { type: "session", label: REVERT_LABEL, ref: launched.sessionId, href: `#/rt/${launched.sessionId}`, status: "running" });
      this.store.setResult(f, "fixing", `上线后出现和这次改动有关的新报错，正在自动撤回：${clip(g.reason, 160)}`);
      f.analysis.push(`自动撤回：${g.reason}`);
    } catch (e) {
      g.status = "revert-failed";
      this.store.setResult(f, "awaiting-human", `自动上线后出现了和这次改动有关的新报错（${clip(g.reason, 120)}），但没能开撤回会话：${clip((e as Error).message, 100)}，请看一下`);
    }
    this.emitFindingResult(f);
    return true;
  }

  /** 撤回会话的对账：撤回合进 main 就把结论排到下一轮重修；没上线交人（这是要人看一眼的情况）。 */
  private async reconcileRevert(f: Finding, task: Finding["tasks"][number], out: SessionOutcome | undefined, now: Date, collectNotes?: Array<{ id: string; text: string }>): Promise<boolean> {
    const g = f.guard;
    if (out?.active) {
      if (now.getTime() - Date.parse(task.at) <= FIX_TIMEOUT_MS || !task.ref || !await this.stopped(task.ref)) return false;
    } else if (out && !out.merged && task.ref) {
      let queued: DeployRequestLike | undefined;
      try { queued = (await this.deps.deployRequests?.())?.get(task.ref); } catch { return false; }
      if (queued && queued.progress?.phase !== "failed") return false;
    }
    task.status = "done";
    if (out?.commits && out.merged) {
      if (g) { g.status = "reverted"; g.at = now.toISOString(); }
      if (out.head) this.store.addTask(f, { type: "commit", label: `撤回提交 ${out.head.slice(0, 7)}（已合入 main，已上线）`, ref: out.head });
      delete f.verify;
      if (f.autonomy) { delete f.autonomy.autoDeployed; delete f.autonomy.allowLarge; delete f.autonomy.allowVisible; delete f.autonomy.approvedBy; }
      const reverts = f.tasks.filter((t) => t.label === REVERT_LABEL).length;
      if (reverts >= MAX_FAILED_ATTEMPTS) this.abandon(f, `已经自动撤回 ${reverts} 次（修好上线后都出了新问题）`, collectNotes);
      else { this.store.setResult(f, "awaiting-human", `${QUEUE_PREFIX}上一次修复上线后出了新问题，已自动撤回；下一轮换个思路重修`); this.emitFindingResult(f, collectNotes); }
      return true;
    }
    if (g) { g.status = "revert-failed"; g.at = now.toISOString(); }
    this.store.setResult(f, "awaiting-human", `自动撤回没有上线（${out?.active ? "撤回会话超过 6 小时还没结束" : !out ? "撤回会话已经不存在" : out.commits ? "撤回提交没能部署" : "撤回会话没有提交"}），上线后出现的问题还在，请看一下：${clip(g?.reason ?? "", 120)}`);
    this.emitFindingResult(f, collectNotes);
    return true;
  }

  /**
   * 结论被记成「不需要改动 / 收益太小 / 已并入同类」，但它的修复会话其实有提交在等上线：
   * 来源有两种——会话当时被额度中断、续跑后才写出提交；或夜检的分析账 / 合并同类误收走了一条已有提交的结论。
   * 改回「等你确认部署」（已合入 main 则直接记已修复），被并入的要从主条目下扶出来。人点的「不修复」不动。
   */
  private reconcileLateCommit(f: Finding, now: Date, collectNotes?: Array<{ id: string; text: string }>): boolean {
    if (now.getTime() - Date.parse(f.updatedAt) > LATE_COMMIT_WINDOW_MS) return false;
    const task = [...f.tasks].reverse().find((t) => t.type === "session");
    if (!task?.ref) return false;
    // 复发后重开的结论：账上最后一个会话是上一次修复的（提交早已合入），不能拿它把这次的判定改回「已修复」
    if (f.verify?.status === "recurred" && f.verify.recurredAt && task.at < f.verify.recurredAt) return false;
    const out = this.deps.inspectSession(task.ref);
    if (!out || out.active || out.gone || !out.commits || !out.head) return false;
    const was = f.resultReason;
    if (!f.tasks.some((t) => t.type === "commit" && t.ref === out.head)) this.store.addTask(f, { type: "commit", label: `提交 ${out.head.slice(0, 7)}（${out.merged ? "已合入 main" : "未合入 main"}）`, ref: out.head });
    if (f.parentId) delete f.parentId;
    f.analysis.push(was.startsWith(NO_CHANGE_REASON)
      ? "更正：修复会话当时被中断（额度耗尽），续跑后才写出提交，此前「不需要改动」是误记。"
      : `更正：这条的修复提交还在等上线，此前被记成「${clip(was, 40)}」是误收，已改回。`);
    if (out.merged) this.store.setResult(f, "fixed", "修复已提交并合入 main");
    else this.store.setResult(f, "awaiting-human", "修复已完成并提交，等你确认部署（此前被夜检误记，已更正）");
    this.emitFindingResult(f, collectNotes);
    return true;
  }

  private async reconcileFixing(f: Finding, now: Date, collectNotes?: Array<{ id: string; text: string }>): Promise<boolean> {
    const task = [...f.tasks].reverse().find((t) => t.type === "session");
    // 接力创建已落盘但自愈状态尚未保存就重启：认领同一幂等操作，不重新创建。
    if (task?.ref && task.label.includes("自动部署")) {
      const recovered = this.deps.recoveredDeploy?.(task.ref);
      if (recovered && recovered !== task.ref) {
        this.recordDeployRelay(f, task, recovered);
        return true;
      }
    }
    const deploy = !!task?.label.includes("自动部署");
    const out = task?.ref ? this.deps.inspectSession(task.ref, { fresh: deploy && (requiresDeployConfirm(f) || f.source === "ui") }) : undefined;
    if (task?.label === REVERT_LABEL) return this.reconcileRevert(f, task, out, now, collectNotes);
    const gated = task?.label === GATED_LABEL && !requiresDeployConfirm(f) && f.source !== "ui";
    const fail = (reason: string, kind: "code" | "quota" | "infra" = "code") => {
      f.retryMode = gated ? "gated" : "confirm";
      if (isTransient(kind)) {
        // 会话里额度 / 服务出问题：不是代码没改好，单独计数并自动重试（再开一个会话）
        f.transientFailures = (f.transientFailures ?? 0) + 1;
        this.store.setResult(f, "failed", `${reason}（${KIND_LABEL[kind]}，连续第 ${f.transientFailures} 次，之后自动重试）`);
      } else {
        f.failedAttempts = (f.failedAttempts ?? 0) + 1;
        // 没做成：次数没用完平台下一轮自己再试；用完了放下（安全红线的才等人）
        if (f.failedAttempts >= MAX_FAILED_ATTEMPTS && this.autonomous(f)) { if (task) task.status = "failed"; this.abandon(f, `${reason}（已经试了 ${f.failedAttempts} 次）`, collectNotes); return true; }
        this.store.setResult(f, "failed", reason);
      }
      if (task) task.status = "failed"; this.emitFindingResult(f, collectNotes); return true;
    };
    if (task?.status === "stopping") {
      if (!task.ref || !await this.stopped(task.ref)) return false;
      if (!out?.commits) return fail(deploy ? "本次部署超过 6 小时还没有结果" : "修复会话超过 6 小时还没有结果");
      task.status = "done";
      return true;
    }
    if (!out) return fail("修复会话已经不存在");
    // 刚让会话去部署：消息发出去到会话真正开始跑之间有一小段空档，别把它当成「跑完了没上线」
    const lastNotice = deployNotices(f).at(-1);
    if (deploy && !out.active && !out.merged && lastNotice && now.getTime() - Date.parse(lastNotice.at) < DEPLOY_GRACE_MS) return false;
    // 部署以队列的真实状态为准：请求还在排队 / 过检查 / 等空闲 / 切换时，会话那一轮早就结束了，这不是「没有成功上线」
    if (deploy && !out.active && !out.merged && task?.ref) {
      let queued: DeployRequestLike | undefined;
      try { queued = (await this.deps.deployRequests?.())?.get(task.ref); } catch { return false; }
      if (queued && queued.progress?.phase !== "failed") return false;
    }
    if (deploy && !out.active && !out.merged && out.commits && this.holdForConfirmation(f, task!, out, collectNotes)) return true;
    if (!out.active && !out.merged && out.commits && !this.moneyLeft()) return false;
    if (deploy && !out.active && !out.merged && !out.gone && out.commits &&
        (classifyFailure(out.failureReason ?? "", out.quotaFailure) === "quota" || f.deployBlockedSession === task?.ref) && this.deps.resumeDeploy) {
      await this.resumeDeployment(f, task!, out);
      return true;
    }
    if (out.active) {
      const timer = deploy && lastNotice ? lastNotice : task!;
      if (now.getTime() - Date.parse(timer.at) - (timer.pausedMs ?? 0) > FIX_TIMEOUT_MS) {
        const why = deploy ? "本次部署超过 6 小时还没有结果" : "修复会话超过 6 小时还没有结果";
        if (task) task.status = "stopping";
        if (task?.ref && await this.stopped(task.ref) && !out.commits) return fail(why);
        if (f.resultReason.startsWith(why)) return false;
        this.store.setResult(f, "fixing", why + "，等待确认旧会话停止");
        return true;
      }
      return false;
    }
    // 额度耗尽 / 进程被打断：会话会被自动续跑，不是「跑完了没改动」，继续等
    if (out.lastTurn === "interrupted" && !out.commits) {
      if (now.getTime() - Date.parse(task!.at) > INTERRUPT_WAIT_MS) return fail("修复会话被中断，8 天内没有恢复");
      if (task && task.status !== "interrupted") { task.status = "interrupted"; return true; }
      return false;
    }
    if (task) task.status = "done";
    if (out.lastTurn === "failed" && !(deploy && out.commits && out.merged)) return fail("修复会话最后一轮失败", classifyFailure(out.failureReason ?? "", out.quotaFailure));
    f.failedAttempts = 0; // 这一轮有结果了（下面几种都是终态）：失败计数归零
    delete f.transientFailures; delete f.retryMode;
    if (out.gone) {
      if (this.autonomous(f)) { this.abandon(f, "修复会话已归档，无法核实结果", collectNotes); return true; }
      this.store.setResult(f, "awaiting-human", "修复会话已归档，无法核实结果，请查看会话"); this.emitFindingResult(f, collectNotes); return true;
    }
    if (out.commits && out.merged) {
      if (out.head) this.store.addTask(f, { type: "commit", label: `提交 ${out.head.slice(0, 7)}（已合入 main）`, ref: out.head });
      this.markFixed(f, "修复已提交并合入 main", out);
    } else if (out.commits && gated) {
      return await this.gateByDiff(f, task!, out, collectNotes);
    } else if (out.commits && deploy) {
      return await this.deployNotLanded(f, task!, out, now, collectNotes);
    } else if (out.commits) {
      if (out.head) this.store.addTask(f, { type: "commit", label: `提交 ${out.head.slice(0, 7)}（未合入 main）`, ref: out.head });
      // 文档类经验升级只许改文档：改到别的文件不拦（本来就要人确认），但要明说，别让人以为只是文档
      const beyondDoc = f.proposalOnly && f.promoteTo === "doc" ? (out.files ?? []).filter((p) => !isDocPath(p)) : [];
      if (beyondDoc.length) f.analysis.push(`改动核对：这是文档类升级，但改到了文档以外的文件——${beyondDoc.slice(0, 8).join("、")}`);
      // 文档类升级只改了文档、又没经人批准：核对没越界就自动上线（安全红线文件照样交人）
      const docOnly = f.proposalOnly && f.promoteTo === "doc" && !beyondDoc.length && (out.files ?? []).length > 0 && !redlineFiles(out.files ?? []).length;
      if (docOnly && !requiresDeployConfirm(f) && this.autonomous(f) && task) {
        f.analysis.push(`改动核对：只改了文档（${(out.files ?? []).slice(0, 6).join("、")}），自动上线。`);
        return await this.autoDeploy(f, task, out, collectNotes);
      }
      const aiUi = !requiresDeployConfirm(f) && f.source === "ui" && f.autonomy?.lane !== "redline" && (!!f.autonomy?.approvedBy || this.humanApproved(f));
      this.store.setResult(f, "awaiting-human", beyondDoc.length ? `修复已完成并提交，但改动超出文档范围（${clip(beyondDoc.join("、"), 120)}），请看过改动再确认部署`
        : aiUi ? "修复已完成并提交，等 AI 看过实际截图后自动上线（拿不准再等你确认部署）" : "修复已完成并提交，等你确认部署");
    } else if (out.lastTurn === "cancelled") {
      this.store.setResult(f, "awaiting-human", "修复会话被中止，没有提交，请查看会话");
    } else {
      this.store.setResult(f, "no-fix", "修复会话核实后判断不需要改动（没有提交）");
    }
    this.emitFindingResult(f, collectNotes);
    return true;
  }

  /**
   * 让会话部署之后，会话停了、提交还没进 main：查部署历史拿到真实结果和原因。
   * 失败且还没补救过 → 把原因回给修复会话，让它修好（或重新登记）再部署，结论继续算部署中；
   * 补救过仍失败 → 交给人，卡片上写明原因和已经自动做过什么。
   */
  private async deployNotLanded(f: Finding, task: Finding["tasks"][number], out: SessionOutcome, now: Date, collectNotes?: Array<{ id: string; text: string }>): Promise<boolean> {
    const lastNotice = deployNotices(f).at(-1);
    const sentAt = lastNotice ? Date.parse(lastNotice.at) : Date.parse(task.at);
    let last: DeployOutcomeLike | undefined;
    try { last = task.ref ? this.deps.lastDeploy?.(task.ref) : undefined; } catch { last = undefined; }
    // 只认这次让它部署之后结束的那次部署；更早的记录是上一回的
    const result = last && last.atMs >= sentAt - 60_000 ? last : undefined;
    // 部署刚完成、main 还没跟上：等一会儿再看，别把「已经上线」当成没上线
    if (result?.ok && now.getTime() - result.atMs < DEPLOY_SETTLE_MS) return false;
    // 成功记录与合入状态冲突属于共同的发布核实问题，不让每个修复会话各自重跑部署。
    const marker = "shared-deploy-state-verification";
    const shared = this.store.state.findings.find((g) => g.result === "fixing" &&
      g.tasks.some((t) => t.type === "notice" && t.ref === marker));
    if (result?.ok || shared) {
      if (!f.tasks.some((t) => t.type === "notice" && t.ref === marker)) {
        this.store.addTask(f, { type: "notice", ref: marker, label: shared ? `共同部署状态待核实（见 ${shared.id}）` : "共同部署状态待核实：部署成功记录与 main 合入状态不一致，暂停自动补救" });
        this.store.setResult(f, "fixing", "发布状态待核实，暂停重复部署补救；确认提交合入后自动收尾");
        if (!shared) this.emitFindingResult(f, collectNotes);
        return true;
      }
      return false;
    }
    let stuck: DeployRequestLike | undefined;
    try { stuck = task.ref ? (await this.deps.deployRequests?.())?.get(task.ref) : undefined; } catch { stuck = undefined; }
    const reason = result && !result.ok ? deployFailureText(result)
      : stuck?.progress?.phase === "failed" ? clip(stuck.progress.detail || "部署没有完成", 160)
      : result?.ok ? "部署记录显示已完成，但修复提交不在 main 里（登记的可能不是修复提交）"
      : "修复会话没有登记部署就结束了";
    const retried = f.deployRetries ?? 0;
    if (!this.moneyLeft()) return false;
    if (!result?.failureDeterministic && retried < MAX_DEPLOY_RETRIES && this.deps.requestDeploy && task.ref) {
      const attempt = deployNotices(f).length + 1;
      f.deployRetries = retried + 1;
      this.store.addTask(f, { type: "notice", label: `${DEPLOY_NOTICE}（第 ${attempt} 次，${DEPLOY_RETRY_NOTICE}：${clip(reason, 80)}）` });
      task.label = DEPLOYING_LABEL; task.status = "running";
      this.store.setResult(f, "fixing", `部署没有成功（${clip(reason, 120)}），已把原因交给修复会话处理并重新部署（自动补救第 ${retried + 1} 次）`);
      try {
        await this.sendDeployment(f, task, out, { attempt, by: "auto", ...(out.head ? { head: out.head } : {}), retryReason: reason });
        return true;
      } catch (e) {
        f.analysis.push(`部署失败后没能自动补救：${clip((e as Error).message, 120)}`);
      }
    }
    task.status = "done";
    if (out.head && !f.tasks.some((t) => t.type === "commit" && t.ref === out.head)) this.store.addTask(f, { type: "commit", label: `提交 ${out.head.slice(0, 7)}（未合入 main）`, ref: out.head });
    const tried = f.deployRetries ? `；已自动补救 ${f.deployRetries} 次仍没过` : "";
    // 自动处理的：补救用完就放下（分支保留）；人确认过部署的、安全红线的仍交人
    if (this.autonomous(f)) { this.abandon(f, `部署没有成功上线：${clip(reason, 120)}${tried}`, collectNotes); return true; }
    this.store.setResult(f, "awaiting-human", `修复已提交，但没有成功上线：${clip(reason, 160)}${tried}`);
    this.emitFindingResult(f, collectNotes);
    return true;
  }

  /**
   * 「修复已提交，等你确认部署」的结论：人在页面上点「确认部署」，平台在修复会话里发一条部署消息。
   * 不核对改动范围（人看过、人决定了）；会话还在跑、分支没了、没提交都不能点。
   */
  async confirmDeploy(findingId: string): Promise<Finding> {
    const f = this.store.finding(findingId);
    if (!f) throw new SelfHealError("没有这条结论", "FINDING_NOT_FOUND", 404);
    if (f.parentId) throw new SelfHealError("这条已并入同类结论，请在那条上一起决定", "FINDING_ABSORBED", 409);
    if (!awaitingDeploy(f)) throw new SelfHealError("这条结论现在没有等你确认部署的修复", "FINDING_NOT_DEPLOYABLE", 409);
    if (!this.deps.requestDeploy) throw new SelfHealError("没有可用的部署通道", "DEPLOY_UNAVAILABLE", 501);
    const task = [...f.tasks].reverse().find((t) => t.type === "session");
    const out = task?.ref ? this.deps.inspectSession(task.ref, { fresh: requiresDeployConfirm(f) || f.source === "ui" }) : undefined;
    if (!task?.ref || !out) throw new SelfHealError("修复会话已经不存在，没法让它部署；提交还在分支上，请手动处理", "SESSION_GONE", 409);
    if (out.active) throw new SelfHealError("修复会话还在运行，等它结束再确认部署", "SESSION_ACTIVE", 409);
    if (out.gone || !out.commits) throw new SelfHealError("修复分支已经清理或没有提交，没法部署", "NO_COMMITS", 409);
    if (!out.merged && !this.moneyLeft()) throw new SelfHealError("今天的自愈预算已用完", "BUDGET_EXHAUSTED", 409);
    if (f.source === "ui" && !out.merged) {
      if (!out.head || out.worktreeHead !== out.head || [...f.tasks].reverse().find(t => t.type === "commit")?.ref !== out.head) {
        this.holdForConfirmation(f, task, out);
        this.store.mutate(() => undefined);
        throw new SelfHealError("修复提交已变化，请核对新提交后重新确认部署", "DEPLOY_HEAD_CHANGED", 409);
      }
      await this.reconcileUiAcceptance(f);
      this.store.mutate(() => undefined);
      if (!awaitingDeploy(f) || f.uiAcceptance?.head !== out.head || f.uiAcceptance.baseCommit !== out.baseCommit || !this.uiAcceptanceComplete(f))
        throw new SelfHealError("实际修复验收截图待补，补齐后才能确认部署", "UI_ACCEPTANCE_PENDING", 409);
      task.confirmedDeployHead = out.head;
      delete task.uiReviewKey;
    }
    if (requiresDeployConfirm(f) && !out.merged) {
      if (!out.head || (out.worktreeHead && out.worktreeHead !== out.head)) throw new SelfHealError("无法确认当前工作区的修复提交，请核实后再部署", "DEPLOY_HEAD_UNKNOWN", 409);
      if ([...f.tasks].reverse().find(t => t.type === "commit")?.ref !== out.head) {
        this.holdForConfirmation(f, task, out);
        this.store.mutate(() => undefined);
        throw new SelfHealError("修复提交已变化，请核对新提交后重新确认部署", "DEPLOY_HEAD_CHANGED", 409);
      }
      task.confirmedDeployHead = out.head;
    }
    if (f.autonomy) delete f.autonomy.autoDeployed;
    f.notifyOrigin = "human";
    delete f.deployRetries; // 人重新点了部署：自动补救的次数重新算
    if (out.merged) {
      this.store.setResult(f, "fixed", "修复已提交并合入 main");
      this.publishResult(f);
      this.store.mutate(() => undefined);
      await this.reclaimWorktrees(this.now());
      return f;
    }
    const prev = { label: task.label, status: task.status, reason: f.resultReason };
    const attempt = deployNotices(f).length + 1;
    this.store.addTask(f, { type: "notice", label: `${DEPLOY_NOTICE}（第 ${attempt} 次，你确认）` });
    task.label = DEPLOYING_LABEL; task.status = "running";
    this.store.setResult(f, "fixing", "你确认部署，已让修复会话部署上线");
    this.store.mutate(() => undefined);
    try {
      await this.sendDeployment(f, task, out, { attempt, by: "human", head: out.head });
    } catch (e) {
      delete task.confirmedDeployHead;
      task.label = prev.label; if (prev.status) task.status = prev.status; else delete task.status;
      this.store.setResult(f, "awaiting-human", prev.reason);
      this.store.mutate(() => undefined);
      throw new SelfHealError(`没能让会话去部署：${clip((e as Error).message, 120)}`, "DEPLOY_FAILED", 502);
    }
    return f;
  }

  /* ------------------------------ 人的决定 ------------------------------ */

  private async startUiPreview(f: Finding, retryOf?: string): Promise<void> {
    if (!this.moneyLeft() || this.sessionsLeft() <= 0) {
      if (f.uiPreview) f.uiPreview = { ...f.uiPreview, status: "pending", lastError: retryOf ?? f.uiPreview.lastError };
      this.deferForBudget(f, this.moneyLeft() ? "sessions" : "money");
      return;
    }
    const attempt = (f.uiPreview?.attempt ?? 0) + 1;
    const excludeRuntimes = f.uiPreview?.excludeRuntimes;
    // 因额度换运行时重做的那次，仍然是同一次「自动补做」
    const lastError = retryOf ?? (f.uiPreview?.status === "generating" ? f.uiPreview.lastError : undefined);
    const autoRetries = f.uiPreview?.autoRetries;
    f.uiPreview = { status: "generating", attempt, startedAt: this.now().toISOString(), ...(excludeRuntimes?.length ? { excludeRuntimes } : {}), ...(autoRetries ? { autoRetries } : {}), ...(lastError ? { lastError } : {}) };
    this.store.setResult(f, "evaluating", "正在隔离预览中生成 Before / After 对比图");
    // 重启时能恢复 generating 状态，预览会话不登记成修复 session，避免被误判为已修复或可部署。
    this.store.mutate(() => undefined);
    try {
      if (!f.uiContext) throw new Error("缺少待审核页面版本，请重新巡检生成方案");
      const launched = await this.deps.launchFix({ findingId: f.id, purpose: "ui-preview", attempt, quotaCeilingPct: this.budget().quotaCeilingPct, board: f.board,
        title: `UI 方案预览：${clip(f.title, 30)}`, prompt: uiPreviewPrompt(f, previewRun(f.id, attempt, f.uiPreview.startedAt), lastError), ...(excludeRuntimes?.length ? { excludeRuntimes } : {}) });
      const { sessionId } = launched;
      (f.doctors ??= []).push({ stage: "preview", name: "界面预览医生", runtime: launched.runtime ?? "unknown", model: launched.model, requestedModel: launched.requestedModel, effort: launched.effort, sessionId, startedAt: this.now().toISOString(), status: "running" });
      f.uiPreview.sessionId = sessionId;
      this.store.addTask(f, { type: "evaluation", label: "隔离方案预览", ref: sessionId, href: `#/rt/${sessionId}` });
    } catch (e) {
      if ((e as Error).message.includes(QUOTA_RESERVE_MARK)) {
        f.uiPreview.status = "pending";
        this.deferForBudget(f, "quota");
      } else this.dropUiPreview(f, `预览会话没开起来：${(e as Error).message}`);
    }
  }

  private uiPreviewPending(f: Finding, error: string): void {
    f.uiPreview = { ...f.uiPreview!, status: "pending", error: clip(error, 300) };
    this.store.setResult(f, "awaiting-human", `对比图待补：${clip(error, 160)}。补齐后才能批准修复`);
  }

  /**
   * 对比图是平台自己的活（用户 2026-12-18 确认）：做不出来不进「等你决定」——补做过还不行就放下这张方案卡，
   * 下次巡检同页再出问题会重新出方案。
   */
  private dropUiPreview(f: Finding, error: string): void {
    f.uiPreview = { ...f.uiPreview!, status: "pending", error: clip(error, 300) };
    this.drop(f, `对比图没做出来（${clip(error, 140)}）。这是平台自己的活，不交你处理；同页下次巡检再出问题会重新出方案`);
  }

  /**
   * 旧规则留下的「对比图待补」（停在等你决定）：没自动补做过的结束旧预览补做一次，补做过的放下。
   * 只在完整对账里跑（要开会话）。
   */
  private async settleStaleUiPreview(f: Finding): Promise<boolean> {
    const preview = f.uiPreview!;
    if ((preview.autoRetries ?? 0) >= MAX_PREVIEW_AUTO_RETRIES || !f.uiContext) {
      this.dropUiPreview(f, preview.error ?? "对比图待补");
      return true;
    }
    if (preview.sessionId && !await this.stopped(preview.sessionId)) return false;
    if (!await this.reviewUiPlan(f)) return true;
    f.uiPreview = { ...preview, autoRetries: (preview.autoRetries ?? 0) + 1 };
    f.analysis.push(`对比图没做出来（${clip(preview.error ?? "", 120)}），按新规则结束旧预览自动补做一次`);
    await this.startUiPreview(f, clip(preview.error ?? "", 300));
    return true;
  }

  private async correctDescription(f: Finding, evidence: UiPreview, error: UiDescriptionError): Promise<boolean> {
    if (evidence.correction || !evidence.sessionId || !this.deps.sendToSession) return false;
    const dir = evidence === f.uiAcceptance ? `.self-heal-acceptance/${f.id}`
      : `.ui-refinement-runs/${previewRun(f.id, evidence.attempt, evidence.startedAt)}`;
    const prompt = `已有截图全部通过校验。仅修改 ${dir}/comparison.json 的 ${error.fields.join("、")} 字段，按原任务中的事实补成非空中文字符串。禁止重新截图、启动预览、修改其他字段、截图登记、代码或提交。无法核实就如实说明。`;
    try {
      await this.deps.sendToSession(evidence.sessionId, prompt, { key: `self-heal-description-${f.id}-${evidence.sessionId}-${evidence.attempt}` });
      if (evidence.waitingForDescription) {
        evidence.pausedMs = Math.max(0, this.now().getTime() - Date.parse(evidence.startedAt));
        delete evidence.waitingForDescription;
      }
      evidence.correction = { fields: error.fields, fingerprint: error.fingerprint };
      evidence.status = "generating";
      f.analysis.push(`复用已核验的截图，仅在原会话补交 ${error.fields.join("、")}`);
      return true;
    } catch (e) { this.deps.log?.(`未能补交说明：${(e as Error).message}`); return false; }
  }

  private async reconcileUiPreview(f: Finding, light = false): Promise<boolean> {
    const preview = f.uiPreview!;
    const out = preview.sessionId ? this.deps.inspectSession(preview.sessionId) : undefined;
    const expired = !preview.waitingForDescription && this.now().getTime() - Date.parse(preview.startedAt) - (preview.pausedMs ?? 0) > 60 * 60_000;
    const capped = this.previewCalls(preview.sessionId) >= PREVIEW_CALL_LIMIT;
    if (capped && out?.active) return false; // enforceSessionBudget 已请求中断
    if ((expired || out?.lastTurn === "interrupted") && preview.sessionId && !await this.stopped(preview.sessionId)) return false;
    if (expired && !preview.sessionId) {
      this.dropUiPreview(f, "预览超时且缺少会话关联，无法确认停止，不自动补做");
      return true;
    }
    if (out && (!out.lastTurn || out.lastTurn === "unknown") && !out.active) return false;
    if (preview.waitingForDescription && !this.moneyLeft()) return false;
    if (out?.active && !expired) return false;
    if (!out && !expired) return false;
    // 额度 / 服务暂时不可用：换运行时那条路已经处理过，再开一个预览会话也是白跑，不自动补做
    let transient = false;
    try {
      if (expired && (out?.active || out?.lastTurn !== "completed")) throw new Error("预览超过 60 分钟未完成，旧会话已停止");
      if (!out || out.gone || out.lastTurn !== "completed") {
        const reason = out?.previewFailureReason || out?.failureReason || "预览会话未完成或已不存在";
        transient = !!out && !out.gone && classifyFailure(out.failureReason ?? reason, out.quotaFailure) !== "code";
        // 预览会话因额度 / 服务暂时不可用没跑完：等它恢复可能要几个小时，直接换一个运行时重做。
        if (light && !capped) return false;
        if (!capped && !preview.correction && out && !out.gone && transient && await this.switchUiPreviewRuntime(f, out)) return true;
        throw new Error(out && !out.gone ? friendlyPreviewFailure(reason, out.quotaFailure) : reason);
      }
      if (out.commits || (out.worktreeHead ?? out.head) !== f.uiContext?.sourceCommit) throw new Error("预览代码版本不匹配或预览会话提交了代码");
      if (!this.deps.readUiPreview) throw new Error("截图导入能力没有接上");
      const images = this.deps.readUiPreview(f);
      f.uiPreview = { ...preview, ...images, status: "ready" };
      delete f.uiPreview.waitingForDescription;
      if (!this.uiImagesComplete(f)) throw new Error("对比截图文件缺失或已改变");
      this.store.setResult(f, "awaiting-human", "Before / After 对比图已齐，请查看建议修正后的预览再决定");
    } catch (e) {
      if (capped) {
        this.dropUiPreview(f, `单次预览已达 ${PREVIEW_CALL_LIMIT} 次模型调用上限，停止自动补做`);
        return true;
      }
      if (light) return false;
      if (e instanceof UiDescriptionError || preview.correction) {
        if (!expired && !this.moneyLeft()) {
          preview.waitingForDescription = true;
          return true;
        }
        if (!expired && e instanceof UiDescriptionError && await this.correctDescription(f, preview, e)) return true;
        this.dropUiPreview(f, `未能仅补齐交付说明：${(e as Error).message}`);
        return true;
      }
      const missing = ["ENOENT", "UI_EVIDENCE_MISSING"].includes((e as NodeJS.ErrnoException).code ?? "");
      const message = missing ? out?.previewFailureReason || "预览会话已结束，但未交付完整对比图；请查看预览会话后重试" : (e as Error).message;
      // 第一次没生成出来：把原因带给一个新的预览会话自动补做一次，不用人点「重新生成」。旧预览还挂着（超时）就先结束它
      if ((preview.autoRetries ?? 0) < MAX_PREVIEW_AUTO_RETRIES && f.uiContext && !transient) {
        if (!f.autonomy?.review && !await this.reviewUiPlan(f)) return true;
        const doctor = (f.doctors ?? []).find((d) => d.stage === "preview" && d.sessionId === preview.sessionId);
        if (doctor) { doctor.status = "failed"; doctor.finishedAt = this.now().toISOString(); doctor.detail = `没生成出对比图，已自动补做：${clip(message, 80)}`; }
        f.uiPreview = { ...preview, autoRetries: (preview.autoRetries ?? 0) + 1 };
        f.analysis.push(`对比图第一次没生成出来（${clip(message, 120)}），自动补做一次`);
        await this.startUiPreview(f, clip(message, 300));
        return true;
      }
      // 补做过还不行 / 额度服务问题换不了运行时：放下，不交人
      this.dropUiPreview(f, preview.lastError ? `自动补做 1 次后仍没生成出来：${message}` : message);
    }
    return true;
  }

  /** 预览会话因额度 / 服务问题中断：把它用的运行时排除，用另一个运行时重新生成（每条结论最多自动换 2 次）。 */
  private async switchUiPreviewRuntime(f: Finding, out: SessionOutcome): Promise<boolean> {
    const preview = f.uiPreview!;
    const excluded = [...new Set([...(preview.excludeRuntimes ?? []), ...(out.runtime ? [out.runtime] : [])])];
    if (!out.runtime || excluded.length > 2) return false;
    if (!f.autonomy?.review && !await this.reviewUiPlan(f)) return true;
    const doctor = (f.doctors ?? []).find((d) => d.stage === "preview" && d.sessionId === preview.sessionId);
    if (doctor) { doctor.status = "failed"; doctor.finishedAt = this.now().toISOString(); doctor.detail = `${out.runtime} 额度或服务暂时不可用，已换运行时重做`; }
    f.uiPreview = { ...preview, excludeRuntimes: excluded };
    await this.startUiPreview(f);
    return true;
  }

  private uiImagesComplete(f: Finding): boolean {
    return !!f.uiPreview?.comparisons?.length && f.uiPreview.comparisons.every((_, index) =>
      !!this.uiPreviewImage(f.id, index, "before") && !!this.uiPreviewImage(f.id, index, "after"));
  }

  uiPreviewImage(id: string, index: number, phase: "before" | "after"): Buffer | undefined {
    const f = this.store.finding(id);
    return f?.uiPreview ? readUiPreviewImage(dirname(this.store.file), id, f.uiPreview, index, phase) : undefined;
  }

  private readonly reviewingPlans = new Set<string>();

  private async reviewUiPlan(f: Finding, check?: Check): Promise<boolean> {
    if (this.reviewingPlans.has(f.id)) return false;
    this.reviewingPlans.add(f.id);
    try { return await this.evaluateUiPlan(f, check); }
    finally { this.reviewingPlans.delete(f.id); }
  }

  /** 只评方案。退回时先改文字再复审，已有旧版图片不能沿用到新版方案。 */
  private async evaluateUiPlan(f: Finding, check?: Check): Promise<boolean> {
    if (f.autonomy?.review === "go" && f.autonomy.lane !== "redline") return true;
    if (f.uiPreview?.status === "generating") f.uiPreview.status = "pending";
    if (f.autonomy?.lane === "redline" || f.autonomy?.review === "no") {
      this.store.setResult(f, "awaiting-human", "方案需要你决定，可按需生成对比图");
      return false;
    }
    if (!this.moneyLeft()) { this.deferForBudget(f, "money", check); return false; }
    const issues = (f.uiIssues ?? []).map(i => `${i.element}：${i.problem}（建议：${i.suggestion}）`).join("；");
    const context = `页面：${f.uiContext?.route ?? ""}。界面问题：${clip(issues, 1200)}。只评方案是否值得实施，通过后才生成预览。`;
    const review = await this.aiReview(f, this.planOf(f), "ui-flow", check, context);
    if (f.parentId || f.resultReason.startsWith("你决定不修复")) return false;
    const base = f.autonomy ?? { lane: "ui-flow" as const, reason: "界面巡检出的界面问题" };
    const split = reviewSplit(review.verdict);
    if (review.noQuota || split === "incomplete") {
      const n = (base.reviewIncomplete ?? 0) + (review.noQuota ? 0 : 1);
      f.autonomy = { ...base, reviewIncomplete: n };
      if (n >= 3) this.drop(f, "界面方案评审连续 3 次没凑齐两份有效意见");
      else this.store.setResult(f, "awaiting-human", `${QUEUE_PREFIX}界面方案评审没凑齐两份有效意见，明晚再评`);
      return false;
    }
    if (split === "rejected") {
      if (base.revisedAt) { this.drop(f, `界面方案${REJECTED_TEXT}（${clip(review.summary, 160)}）`); return false; }
      const revised = await this.revise(f, this.planOf(f), review.summary, check, context);
      if (f.parentId || f.resultReason.startsWith("你决定不修复")) return false;
      if (revised === "money") { this.deferForBudget(f, "money", check); return false; }
      if (!revised) { this.drop(f, "界面方案评审未通过，未能按意见修改方案"); return false; }
      f.autonomy = { ...f.autonomy!, review: "revise" };
      if (f.uiPreview) f.uiPreview = { status: "pending", attempt: f.uiPreview.attempt, startedAt: f.uiPreview.startedAt };
      return this.evaluateUiPlan(f, check);
    }
    f.autonomy = { ...base, review: split === "go" ? "go" : "no" };
    if (split === "go") return true;
    const why = `界面方案：${SPLIT_TEXT}，需要你决定，可按需生成对比图（${clip(review.summary, 160)}）`;
    this.store.setResult(f, "awaiting-human", why);
    return false;
  }

  /** 新方案已经评过，图齐直接进修复。旧版已出图的方案只补评审。 */
  private async reconcileUiReview(f: Finding): Promise<boolean> {
    if (f.autonomy?.lane === "redline" || f.autonomy?.review === "no" || f.tasks.some(t => t.type === "session")) return false;
    if (f.uiPreview?.status !== "ready" && f.autonomy?.review !== "revise") return false;
    if (isQueued(f) && f.uiPreview?.status !== "ready") return false;
    if (f.autonomy?.review === "revise" && f.uiPreview?.status === "ready") {
      f.uiPreview = { status: "pending", attempt: f.uiPreview.attempt, startedAt: f.uiPreview.startedAt };
    }
    if (!this.moneyLeft()) {
      if (isQueued(f)) return false;
      this.deferForBudget(f, "money");
      return true;
    }
    if (!await this.reviewUiPlan(f)) return true;
    if (f.uiPreview?.status !== "ready") {
      await this.startUiPreview(f);
      return true;
    }
    if (!this.uiImagesComplete(f)) return false;
    if (!this.moneyLeft() || this.sessionsLeft() <= 0) {
      if (isQueued(f)) return false;
      this.deferForBudget(f, this.moneyLeft() ? "sessions" : "money");
      return true;
    }
    this.approve(f, { allowVisible: true });
    f.autonomy!.approvedPlanKey = uiPlanKey(f);
    f.failedAttempts = 0;
    this.store.addTask(f, { type: "notice", label: "AI 评审一致认可界面方案" });
    await this.launch(f, this.planOf(f), "confirm", "界面方案 AI 评审一致认可，自动修复", "nightly");
    return true;
  }

  /** 无人值守的界面上线共用同一道验收。每批两组四图，任何一组缺证据或未获两席认可都停下。 */
  private async reconcileUiAutoDeploy(f: Finding): Promise<boolean> {
    if (!aiDeciding(f) || !this.moneyLeft()) return false;
    const a = (f.autonomy ??= { lane: "ui-flow", reason: "已批准修复", approvedBy: "human" });
    const task = [...f.tasks].reverse().find(t => t.type === "session");
    const current = () => this.store.finding(f.id) === f && !f.parentId && aiDeciding(f)
      && f.autonomy === a && [...f.tasks].reverse().find(t => t.type === "session") === task;
    const stop = (reason: string) => {
      if (!current()) return false;
      a.acceptance = "no";
      if (task) delete task.uiReviewKey;
      this.store.setResult(f, "awaiting-human", `修复已完成并提交，${clip(reason, 220)}，请核对截图，等你确认部署`);
      this.emitFindingResult(f);
      return true;
    };
    if (!task?.ref || (!this.humanApproved(f) && a.review !== "go")) return stop("无法核实原方案批准记录");
    const out = this.deps.inspectSession(task.ref, { fresh: true });
    if (out?.active) return false;
    if (!out?.head || !out.commits || out.gone || out.worktreeHead !== out.head || !out.baseCommit) return stop("无法核实实际修复提交");
    if (out.merged) { this.markFixed(f, "修复已提交并合入 main", out); return true; }
    if (!this.deps.requestDeploy) return stop("自动部署通道不可用");
    if (!this.uiImagesComplete(f)) return stop("批准的预览截图缺失或已改变");
    const scope = uiScopeError(f, out);
    if (scope) return stop(scope);
    if (!this.uiAcceptanceComplete(f)) {
      if (f.uiAcceptance?.status === "generating" || f.uiAcceptance?.waitingForDescription) return false;
      if (f.uiAcceptance?.status === "pending" && f.uiAcceptance.error && !a.acceptanceRetried) {
        if (this.sessionsLeft() <= 0) return false;
        a.acceptanceRetried = true;
        try { await this.retryUiAcceptance(f.id); } catch (e) { f.analysis.push(`实际修复截图自动补做没开起来：${clip((e as Error).message, 100)}`); }
        return true;
      }
      return stop("实际修复截图不全或内容已改变");
    }
    const actual = f.uiAcceptance!;
    if (actual.fixSessionId !== task.ref || actual.baseCommit !== out.baseCommit || actual.head !== out.head) return stop("截图不属于当前修复会话或提交");
    const key = uiReviewKey(f, out);
    // 旧版的 go 只看了摘要，不能当作截图验收凭据。
    if (a.acceptance !== "go" || task.uiReviewKey !== key) {
      delete a.acceptance;
      delete task.uiReviewKey;
      try {
        const scenes = matchUiScenes(f);
        const context = JSON.stringify({ 批准的预览: f.uiPreview!.summary, 预览数据: f.uiPreview!.fixture,
          实际改动: actual.summary, 实际数据: actual.fixture, 批准范围: f.uiContext!.files, 实际文件: out.files });
        for (let i = 0; i < scenes.length; i += 2) {
          const batch = await uiReviewBatch(dirname(this.store.file), f, scenes.slice(i, i + 2));
          if (!current()) return false;
          if (!this.moneyLeft()) return stop("预算不足，未完成所有场景的看图验收");
          const review = await this.aiReview(f, this.planOf(f), "ui-flow", undefined, context, batch);
          if (!current()) return false;
          if (!review.go) {
            const why = review.verdict.votes.length < 2 ? "截图验收未获得两份有效看图意见"
              : reviewSplit(review.verdict) === "split" ? "实际改出来的样子几个 AI 意见不一致" : "实际截图未通过验收";
            return stop(`${why}（${review.summary}）`);
          }
        }
      } catch (error) {
        return stop(`截图无法完成验收（${(error as Error).message}）`);
      }
    }
    // 模型调用期间会话可能换提交、补图或被人否决。以发送前的事实为准。
    if (!current()) return false;
    const latest = this.deps.inspectSession(task.ref, { fresh: true });
    if (!latest || latest.active || latest.gone || !latest.commits || latest.worktreeHead !== out.head || uiReviewKey(f, latest) !== key
        || !this.uiImagesComplete(f) || !this.uiAcceptanceComplete(f)) return stop("验收期间提交或截图证据发生变化");
    if (latest.merged) { this.markFixed(f, "修复已提交并合入 main", latest); return true; }
    task.uiReviewKey = key;
    a.acceptance = "go";
    f.analysis.push(`实际修复截图共 ${actual.comparisons!.length} 组，均经双模型看图验收认可，提交 ${latest.head!.slice(0, 8)}。`);
    return await this.autoDeploy(f, task, latest);
  }

  /**
   * 每天北京时间 9 点后发一份自愈日报（随 5 分钟对账检查，一天一份）：先按模板拼，再用便宜模型改写成大白话；
   * 存档最近 30 份给日报页，通知点开进日报页。花费记进当天预算。
   */
  async flushDailyReport(opts: { force?: boolean } = {}): Promise<DailyReport | null> {
    const { store } = this.deps;
    store.refresh();
    const now = this.now();
    const today = beijingDateKey(now);
    if (!opts.force && (now.getTime() < beijingRunToday(now, DAILY_REPORT_HOUR, 0).getTime() || store.state.lastDailyReportDate === today || this.isRunning())) return null;
    // 先占住今天（两个进程同时在线时只发一份）
    store.mutate((s) => { s.lastDailyReportDate = today; });
    const prev = (store.state.dailyReports ?? []).at(-1);
    const fromMs = Math.max(prev ? Date.parse(prev.to) : 0, now.getTime() - DAILY_REPORT_MAX_WINDOW_MS, now.getTime() - (prev ? DAILY_REPORT_MAX_WINDOW_MS : 24 * HOUR_MS));
    const yesterday = beijingDateKey(now.getTime() - 24 * HOUR_MS);
    const nightly = store.state.lastNightly;
    const nightlyText = nightly && (nightly.date === today || nightly.date === yesterday) ? [nightly.tests, ...(nightly.coverageAlerts ?? []).slice(0, 2)].filter(Boolean).join("；") : "";
    const tests = [nightlyText, weeklyFastLaneText(this.readRegressionStatus(), prev?.to, now)].filter(Boolean).join("\n\n");
    const monday = (beijingParts(now)?.weekday ?? 0) === WEEKLY_DECISION_DAY;
    let watches: ReturnType<EffectWatchService["reportLines"]> = [];
    try { watches = this.deps.watches?.reportLines(now, fromMs, (key) => this.metricObservedSince(key), this.watchRepairs()) ?? []; }
    catch (e) { this.deps.log?.(`日报读效果观察失败：${(e as Error).message}`); }
    let memoryAlign: string | undefined;
    try { memoryAlign = this.memoryAlignment?.reportLine(fromMs, now.getTime()); } catch (e) { this.deps.log?.(`日报读记忆对齐失败：${(e as Error).message}`); }
    const absorbed = store.state.checks.filter((c) => {
      const at = Date.parse(c.finishedAt ?? c.startedAt);
      return at >= fromMs && at < now.getTime();
    }).reduce((sum, c) => sum + (c.absorbed ?? 0), 0);
    let report = buildDailyReport({
      now, from: new Date(fromMs), findings: store.state.findings, needsHuman, isQueued, waitingSince, absorbed,
      budget: this.budget(new Date(now.getTime() - 24 * HOUR_MS)), ...(tests ? { tests } : {}), monday, staleDays: STALE_DECISION_DAYS,
      ...(watches.length ? { watches } : {}), ...(memoryAlign ? { memoryAlign } : {})
    });
    if (this.moneyLeft()) report = await rewritePlain(this.deps.port, report, store.state.findings, this.now);
    this.spendExtra(report.costUsd);
    store.mutate((s) => { s.dailyReports = keepReports(s.dailyReports, report); if (monday) s.weeklyDecisionDigest = { date: today, total: report.weekly?.total ?? 0 }; });
    const notice = reportNotice(report);
    this.deps.notify({ id: `self-heal:daily:${today}`, title: notice.title, body: notice.body, href: "#/settings/selfheal/daily" });
    return report;
  }

  /** 效果观察：当前全部观察（带进度）与可观察的指标清单。没接上返回 null。 */
  watchViews(): { watches: EffectWatchView[]; metrics: ReturnType<EffectWatchService["metricList"]> } | null {
    const w = this.deps.watches;
    if (!w) return null;
    this.store.refresh();
    return { watches: w.views(this.now(), (key) => this.metricObservedSince(key), this.watchRepairs()), metrics: w.metricList() };
  }

  private watchRepairs() {
    return { findings: this.store.state.findings, isQueued, awaitingDeploy, deployingOf };
  }

  /** 登记一条效果观察（迭代上线后由会话或脚本调用）。输入不对抛 WatchInputError。 */
  addWatch(spec: WatchSpec): EffectWatch {
    if (!this.deps.watches) throw new SelfHealError("效果观察没有接上", "SELF_HEAL_WATCH_OFF", 404);
    return this.deps.watches.add(spec, this.now());
  }

  closeWatch(id: string, reason: string): EffectWatch {
    if (!this.deps.watches) throw new SelfHealError("效果观察没有接上", "SELF_HEAL_WATCH_OFF", 404);
    const w = this.deps.watches.close(id, reason, this.now());
    if (!w) throw new SelfHealError("没有这条效果观察", "SELF_HEAL_WATCH_NOT_FOUND", 404);
    return w;
  }

  dailyReports(limit = 30): DailyReport[] {
    this.store.refresh();
    return [...(this.store.state.dailyReports ?? [])].reverse().slice(0, limit);
  }

  /** 待部署只核对正式修复的证据；不能改变修复结果或把补图会话登记为修复会话。 */
  private async reconcileUiAcceptance(f: Finding, light = false): Promise<boolean> {
    const task = [...f.tasks].reverse().find((t) => t.type === "session");
    const out = task?.ref ? this.deps.inspectSession(task.ref) : undefined;
    if (!task?.ref || !out?.head || !out.baseCommit || out.gone) return false;
    if (out.active) {
      const evidence = f.uiAcceptance;
      if (evidence?.status !== "generating" || evidence.sessionId !== task.ref || !evidence.correction
        || this.now().getTime() - Date.parse(evidence.startedAt) - (evidence.pausedMs ?? 0) <= 60 * 60_000
        || !await this.stopped(task.ref)) return false;
      return this.reconcileUiAcceptance(f, light);
    }
    const commit = f.tasks.filter((t) => t.type === "commit").at(-1);
    if (commit?.ref !== out.head) this.store.addTask(f, { type: "commit", label: `提交 ${out.head.slice(0, 7)}（未合入 main）`, ref: out.head });
    const old = f.uiAcceptance;
    const same = old?.head === out.head && old.baseCommit === out.baseCommit && old.fixSessionId === task.ref;
    // 历史条目缺上下文时，即使之前已失败，也应恢复上下文并重新导入已有交付。
    const missingContext = !f.uiContext;
    if (missingContext) f.uiContext = this.deps.recoverUiContext?.(f);
    if (same && old.waitingForDescription && (light || !this.moneyLeft())) return false;
    if (same && old.status === "pending" && !missingContext && !old.waitingForDescription) return false;
    if (same && old.status === "ready") {
      if (this.uiAcceptanceComplete(f)) return false;
      // 冻结后被替换的证据不能从原工作区悄悄覆盖并继续放行。
      f.uiAcceptance = { ...old, status: "pending", error: "实际修复截图文件缺失或已改变" };
      return true;
    }
    // 正式修复完成时直接尝试导入；旧条目没有交付文件则保持待补，不重新启动预览。
    const evidence = same ? old : {
      status: "pending" as const, attempt: (old?.attempt ?? 0) + 1, startedAt: this.now().toISOString(),
      baseCommit: out.baseCommit, head: out.head, fixSessionId: task.ref, sessionId: task.ref
    };
    f.uiAcceptance = evidence;
    try {
      if (!f.uiContext) throw new Error("缺少原始 UI 巡检上下文，无法从原始巡检记录恢复页面与来源版本");
      if (evidence.status === "generating") {
        const capture = evidence.sessionId ? this.deps.inspectSession(evidence.sessionId) : undefined;
        if (this.now().getTime() - Date.parse(evidence.startedAt) - (evidence.pausedMs ?? 0) > 60 * 60_000) {
          if (evidence.sessionId && !await this.stopped(evidence.sessionId)) return false;
          throw new Error("补验收超过 60 分钟，已停止");
        }
        if (!capture || capture.active) return false;
        if (capture.gone || capture.lastTurn !== "completed") throw new Error(capture.failureReason || "补验收会话未完成或已不存在");
        if ((capture.worktreeHead ?? capture.head) !== evidence.head) throw new Error("补验收会话代码版本与修复提交不匹配");
      }
      if (!this.deps.readUiAcceptance) throw new Error("实际修复截图导入能力没有接上");
      const images = this.deps.readUiAcceptance(f);
      f.uiAcceptance = { ...evidence, ...images, status: "ready" };
      delete f.uiAcceptance.error;
      delete f.uiAcceptance.waitingForDescription;
      if (!this.uiAcceptanceComplete(f)) throw new Error("实际修复截图文件缺失或已改变");
    } catch (e) {
      if (e instanceof UiDescriptionError || evidence.correction) {
        if (light || !this.moneyLeft()) {
          f.uiAcceptance = { ...evidence, status: "pending", waitingForDescription: true };
          return true;
        }
        if (e instanceof UiDescriptionError && await this.correctDescription(f, evidence, e)) return true;
        if (f.autonomy) f.autonomy.acceptanceRetried = true;
      }
      f.uiAcceptance = { ...evidence, waitingForDescription: false, status: "pending", error: (e as NodeJS.ErrnoException).code === "ENOENT"
        ? "这次修复还没有完整验收截图，请补齐后再确认部署。" : clip((e as Error).message, 300) };
    }
    return true;
  }

  private uiAcceptanceComplete(f: Finding): boolean {
    return f.uiAcceptance?.status === "ready" && !!f.uiAcceptance.comparisons?.length && f.uiAcceptance.comparisons.every((_, i) =>
      !!this.uiAcceptanceImage(f.id, i, "before") && !!this.uiAcceptanceImage(f.id, i, "after"));
  }

  uiAcceptanceImage(id: string, index: number, phase: "before" | "after"): Buffer | undefined {
    const f = this.store.finding(id), evidence = f?.uiAcceptance;
    const commit = f?.tasks.filter((t) => t.type === "commit").at(-1);
    return evidence && commit?.ref === evidence.head ? readUiPreviewImage(dirname(this.store.file), id, evidence, index, phase, "acceptance") : undefined;
  }

  async retryUiAcceptance(id: string): Promise<Finding> {
    const f = this.store.finding(id);
    if (!f || f.source !== "ui") throw new SelfHealError("没有这条 UI 结论", "FINDING_NOT_FOUND", 404);
    if (f.parentId || !awaitingDeploy(f)) throw new SelfHealError("这条修复现在不处于待部署阶段", "FINDING_NOT_DEPLOYABLE", 409);
    if (!f.uiContext) {
      f.uiContext = this.deps.recoverUiContext?.(f);
      this.store.mutate(() => undefined);
      if (!f.uiContext) throw new SelfHealError("缺少原始 UI 巡检上下文，无法核实验收页面与来源版本；请先恢复原始巡检记录", "UI_CONTEXT_MISSING", 409);
    }
    if (f.uiAcceptance?.sessionId && !this.confirmedStopped(f.uiAcceptance.sessionId)) throw new SelfHealError("验收会话仍在运行或尚未确认停止，请稍后刷新", "UI_ACCEPTANCE_RUNNING", 409);
    if (f.uiAcceptance?.status === "generating" || f.uiAcceptance?.waitingForDescription) throw new SelfHealError("验收截图仍在生成，请稍后刷新", "UI_ACCEPTANCE_RUNNING", 409);
    const task = [...f.tasks].reverse().find((t) => t.type === "session");
    const out = task?.ref ? this.deps.inspectSession(task.ref) : undefined;
    if (!task?.ref || !out || out.active || out.gone || !out.commits || !out.head || !out.baseCommit) throw new SelfHealError("无法核实修复分支和起点，请查看修复会话", "UI_ACCEPTANCE_VERSION_MISSING", 409);
    if (!this.moneyLeft() || this.sessionsLeft() <= 0) throw new SelfHealError("今天的自愈预算已用完", "BUDGET_EXHAUSTED", 409);
    f.uiAcceptance = { status: "generating", attempt: (f.uiAcceptance?.attempt ?? 0) + 1, startedAt: this.now().toISOString(),
      baseCommit: out.baseCommit, head: out.head, fixSessionId: task.ref };
    this.store.mutate(() => undefined);
    try {
      const launched = await this.deps.launchFix({ findingId: f.id, purpose: "ui-acceptance", quotaCeilingPct: this.budget().quotaCeilingPct, attempt: f.uiAcceptance.attempt, board: f.board,
        title: `补齐修复验收：${clip(f.title, 30)}`, prompt: uiAcceptancePrompt(f, out.baseCommit, out.head) });
      const { sessionId } = launched;
      (f.doctors ??= []).push({ stage: "acceptance", name: "修复验收医生", runtime: launched.runtime ?? "unknown", model: launched.model, requestedModel: launched.requestedModel, effort: launched.effort, sessionId, startedAt: this.now().toISOString(), status: "running" });
      f.uiAcceptance.sessionId = sessionId;
      this.store.addTask(f, { type: "evaluation", label: "实际修复验收", ref: sessionId, href: `#/rt/${sessionId}` });
    } catch (e) { f.uiAcceptance = { ...f.uiAcceptance, status: "pending", error: clip((e as Error).message, 300) }; }
    this.store.mutate(() => undefined);
    await this.reclaimWorktrees(this.now());
    return f;
  }

  async retryUiPreview(id: string): Promise<Finding> {
    const f = this.store.finding(id);
    if (!f || f.source !== "ui") throw new SelfHealError("没有这条 UI 结论", "FINDING_NOT_FOUND", 404);
    // 对比图没做出来被放下的方案（平台自己的活，不交人）：人在列表里看到了还可以手动再生成一次
    const droppedPreview = f.result === "no-fix" && f.resultReason.startsWith(ABANDON_PREFIX) && f.uiPreview?.status === "pending";
    if (f.parentId || (f.result === "no-fix" && !droppedPreview) || f.result === "fixed" || f.result === "fixing" || awaitingDeploy(f)) throw new SelfHealError("这条结论不需要生成预览", "FINDING_NOT_PENDING", 409);
    if (f.uiPreview?.sessionId && !this.confirmedStopped(f.uiPreview.sessionId)) throw new SelfHealError("隔离预览仍在运行或尚未确认停止，请稍后刷新", "UI_PREVIEW_RUNNING", 409);
    if (f.uiPreview?.status === "generating" || this.reviewingPlans.has(f.id)) throw new SelfHealError("隔离预览仍在生成，请稍后刷新", "UI_PREVIEW_RUNNING", 409);
    if (!this.moneyLeft() || this.sessionsLeft() <= 0) throw new SelfHealError("今天的自愈预算已用完", "BUDGET_EXHAUSTED", 409);
    if (f.autonomy?.review !== "no" && f.autonomy?.lane !== "redline" && !await this.reviewUiPlan(f)) {
      this.store.mutate(() => undefined);
      return f;
    }
    if (f.uiPreview) delete f.uiPreview.excludeRuntimes; // 人手动重试：之前因额度排除的运行时可能已经恢复（自动补做每条结论只有 1 次，手动重试不重置）
    await this.startUiPreview(f);
    this.store.mutate(() => undefined);
    await this.reclaimWorktrees(this.now());
    return f;
  }

  /** 待人类审核的结论：批准（开修复会话，修完等确认部署）或不修复。 */
  async decide(findingId: string, decision: "approve" | "reject", opts: { reason?: UiRulingReason; note?: string } = {}): Promise<Finding> {
    const f = this.store.finding(findingId);
    if (!f) throw new SelfHealError("没有这条结论", "FINDING_NOT_FOUND", 404);
    if (f.parentId) throw new SelfHealError("这条已并入同类结论，请在那条上一起决定", "FINDING_ABSORBED", 409);
    // 平台自己放下的自动修复（分支保留）：人仍可以点「批准修复」再给一次机会
    const abandoned = decision === "approve" && f.result === "no-fix" && f.resultReason.startsWith(ABANDON_PREFIX);
    if (f.result !== "awaiting-human" && f.result !== "failed" && !abandoned && !(decision === "reject" && f.result === "evaluating" && f.uiPreview?.status === "generating")) throw new SelfHealError("这条结论已经在处理或已有结果，不需要再决定", "FINDING_NOT_PENDING", 409);
    if (decision === "approve" && awaitingDeploy(f)) throw new SelfHealError("这条修复已提交，请在验收后确认部署", "FINDING_NOT_PENDING", 409);
    if (decision === "reject") {
      this.applyReject(f, opts);
      this.store.mutate(() => undefined);
      await this.reclaimWorktrees(this.now());
      return f;
    }
    if (f.source === "ui" && (f.uiPreview?.status !== "ready" || !this.uiImagesComplete(f))) throw new SelfHealError("Before / After 对比图待补，补齐后才能批准修复", "UI_PREVIEW_PENDING", 409);
    if (f.proposalOnly) f.requireDeployConfirm = true;
    f.autonomy = { ...(f.autonomy ?? { lane: "auto", reason: "人工批准" }), approvedBy: "human" };
    if (f.source === "ui") f.autonomy.approvedPlanKey = uiPlanKey(f);
    const plan = this.planOf(f);
    f.failedAttempts = 0; // 人明确要再试一次：不受自动重试上限约束
    delete f.transientFailures;
    this.store.addTask(f, { type: "notice", label: "你批准修复" });
    if (!this.moneyLeft() || this.sessionsLeft() <= 0) {
      this.deferForBudget(f, this.moneyLeft() ? "sessions" : "money");
      this.store.mutate(() => undefined);
      return f;
    }
    if (!await this.launch(f, plan, "confirm", "你批准修复", "human")) { this.store.mutate(() => undefined); throw new SelfHealError(f.resultReason, "LAUNCH_FAILED", 502); }
    this.store.mutate(() => undefined);
    return f;
  }

  /** 混合批量确认沿用单条校验；每条独立返回结果。 */
  async approveMany(ids: string[]): Promise<{ done: string[]; failed: Array<{ id: string; title?: string; error: string }> }> {
    const done: string[] = [], failed: Array<{ id: string; title?: string; error: string }> = [];
    for (const id of [...new Set(ids)]) {
      try {
        const f = this.store.finding(id);
        if (f && awaitingDeploy(f)) await this.confirmDeploy(id);
        else await this.decide(id, "approve");
        done.push(id);
      } catch (e) { failed.push({ id, title: this.store.finding(id)?.title, error: (e as Error).message }); }
    }
    return { done, failed };
  }

  /** 一次批准只适用于来源未要求单独确认的修复。通知与后台对账必须使用同一条件。 */
  private canContinueAfterApproval(f: Finding): boolean {
    return f.source !== "ui" && awaitingDeploy(f) && !requiresDeployConfirm(f) && this.humanApproved(f) && !/没有成功上线|超出.*范围/.test(f.resultReason);
  }

  private humanApproved(f: Finding): boolean {
    return f.autonomy?.approvedBy === "human" || f.tasks.some((t) => t.type === "notice" && t.label === "你批准修复");
  }

  /** 把一条结论记成「不修复」（只改内存里的结论，落盘和回收工作区由调用方做）：单条决定和批量共用。 */
  private applyReject(f: Finding, opts: { reason?: UiRulingReason; note?: string }): void {
    if (f.uiPreview?.status === "generating") f.uiPreview = { ...f.uiPreview, status: "pending", error: "你决定不修复" };
    // 界面结论的「不修复」= 这类问题可以接受：沉淀成界面裁定，夜检评审时放行同类（已修好等部署的「不上线」不算）
    const ruled = f.source === "ui" && !awaitingDeploy(f) ? this.recordUiRulings(f, opts) : 0;
    this.store.setResult(f, "no-fix", `你决定不修复${opts.reason ? `：${UI_RULING_REASON_LABEL[opts.reason]}` : ""}${ruled ? `；已记入界面裁定（${ruled} 处），夜检遇到同类问题不再出方案` : ""}`);
  }

  /**
   * 批量「不修复」：逐条按单条决定的同一套规则判，能记的记下，不能的带原因返回，不因为其中一条不行就整批作废。
   * 支持待修复和待部署混选；原因「规范该调整」对全站放行，仍只能逐条选。
   * 这一批共用同一个原因和备注；一次落盘、回收一次工作区。
   */
  async rejectMany(ids: string[], opts: { reason?: UiRulingReason; note?: string } = {}): Promise<{ done: string[]; failed: Array<{ id: string; title?: string; error: string }> }> {
    if (opts.reason === "rule-change") throw new SelfHealError("「规范该调整」会对全站放行，只能逐条决定", "BATCH_RULE_CHANGE", 400);
    this.store.refresh();
    const done: string[] = [], failed: Array<{ id: string; title?: string; error: string }> = [];
    for (const id of [...new Set(ids)]) {
      const f = this.store.finding(id);
      const why = !f ? "没有这条结论"
        : f.parentId ? "已并入同类结论，请在那条上一起决定"
        : f.result !== "awaiting-human" && f.result !== "failed" && !(f.result === "evaluating" && f.uiPreview?.status === "generating") ? "已经在处理或已有结果"
        : "";
      if (!f || why) { failed.push({ id, ...(f ? { title: f.title } : {}), error: why }); continue; }
      this.applyReject(f, opts);
      done.push(id);
    }
    if (done.length) { this.store.mutate(() => undefined); await this.reclaimWorktrees(this.now()); }
    return { done, failed };
  }

  /** 把这条 UI 结论的每一处问题记成界面裁定：原因选「规范该调整」放行全站，否则只放行这个页面。返回记了几条。 */
  private recordUiRulings(f: Finding, opts: { reason?: UiRulingReason; note?: string }): number {
    const issues = uiIssuesOf(f);
    const route = f.uiContext?.route;
    if (!issues.length || !route) return 0;
    const note = opts.note?.trim().slice(0, 120);
    this.store.addUiRulings(issues.map((i) => ({
      route, routeName: routeNameOf(route), scope: opts.reason === "rule-change" ? "global" as const : "page" as const,
      principle: i.principle, element: i.element, problem: i.problem,
      ...(opts.reason ? { reason: opts.reason } : {}), ...(note ? { note } : {}), findingId: f.id
    })));
    this.uiSnapshotCache = null;
    return issues.length;
  }

  /**
   * 部署前界面检查（L1）里人判「不用修」：记成 source=polish 的界面裁定。默认只放行这一页；
   * 原因选「规范该调整」放行所有页面上的同一类问题 + 同一个元素。之后的界面检查命中就按先例放行，不算阻断。
   */
  addPolishRuling(input: { appId: string; route: string; kind: string; element: string; detail: string; reason?: UiRulingReason; note?: string; platformSessionId?: string }): UiRuling {
    const note = input.note?.trim().slice(0, 120);
    const [rule] = this.store.addUiRulings([{
      source: "polish", appId: input.appId, route: input.route,
      routeName: input.appId === "heji-web" ? routeNameOf(input.route) : `${input.appId} ${input.route}`,
      scope: input.reason === "rule-change" ? "global" : "page",
      principle: input.kind, element: input.element.slice(0, 200), problem: input.detail.slice(0, 200),
      ...(input.reason ? { reason: input.reason } : {}), ...(note ? { note } : {}),
      findingId: `polish:${input.platformSessionId ?? "manual"}`,
    }]);
    this.uiSnapshotCache = null;
    return rule!;
  }

  /** 撤销一条界面裁定：之后夜检遇到同类问题照常出方案。 */
  removeUiRuling(id: string): boolean {
    const ok = this.store.removeUiRuling(id);
    if (ok) this.uiSnapshotCache = null;
    return ok;
  }

  /** 从结论里还原方案（人批准时用）：分析过程里存的是文字，这里优先取错误统计 / 链路分诊里的原始结构。
   * 簇键合并的结论用最近一次出现的原始指纹去查（members 里存着被并进来的那些指纹）。 */
  private planOf(f: Finding): Plan {
    // 方案在创建时就落库了：cache / flaky / 用户上报这类回不到上游去捞，以前这里会退化成空方案
    if (f.plan?.proposal.length || f.plan?.acceptance.length) return f.plan;
    const a = f.source === "stats" ? this.deps.errorStats.store.state.assessments[f.key] : undefined;
    if (a) return { title: a.title, rootCause: a.rootCause, impact: a.impact, proposal: a.proposal, benefit: a.benefit, cost: a.cost, risk: a.risk, acceptance: a.acceptance };
    const keys = f.members?.length ? f.members : [f.key];
    const t = this.deps.traceFindings()
      .filter((x) => keys.includes(x.fingerprint) && x.triage)
      .sort((x, y) => y.lastSeen.localeCompare(x.lastSeen))[0]?.triage;
    if (t) return { title: t.title, rootCause: t.likelyCause, impact: t.impact, proposal: t.solution, benefit: t.benefit, cost: "未评估", risk: t.risk, acceptance: t.acceptance };
    return { title: f.title, rootCause: f.conclusion, impact: "", proposal: [], benefit: "", cost: "", risk: "", acceptance: [] };
  }

  /* ------------------------------ 合并同类结论 ------------------------------ */

  /**
   * 把同一根因被指纹拆开的待审结论合并成一条（方案 C）：一组只留一条等人决定，其余沉为子项，
   * 不再单独计入待处理、也不能单独决定。判定条件与簇键（cluster.ts）一致：只并「读取超时 / 网络断开 / 接口 5xx」
   * 这类传输层报错，其余报错本来就不是同一根因，不合并。
   */
  /** 子项的子项：挂在「已经被并走」的条目下面的那些，重新挂到真正的主条目上（页面上才看得到）。 */
  private adoptOrphans(): number {
    const { store } = this.deps;
    const byId = new Map(store.state.findings.map((f) => [f.id, f]));
    let moved = 0;
    for (const f of store.state.findings) {
      if (!f.parentId) continue;
      let parent = byId.get(f.parentId), hops = 0;
      while (parent?.parentId && hops++ < 8) parent = byId.get(parent.parentId);
      if (parent && parent.id !== f.parentId) { f.parentId = parent.id; moved++; }
    }
    return moved;
  }

  mergeClusters(opts: { board?: BoardId } = {}): MergeSummary {
    const { store } = this.deps;
    store.refresh();
    // 以前几轮并出来的旧账里可能有子项挂在子项下面（并的时候还没收养），顺手扶正
    if (this.adoptOrphans()) store.save();
    const typeOf = new Map<string, string | undefined>();
    for (const t of this.deps.traceFindings()) typeOf.set(t.fingerprint, t.errorType);
    const groups = new Map<string, Finding[]>();
    for (const f of store.state.findings) {
      if (f.parentId || (f.result !== "awaiting-human" && f.result !== "failed") || awaitingDeploy(f)) continue;
      if (opts.board && f.board !== opts.board) continue;
      const direct = transportTypeOfKey(f.key);
      const key = direct ? f.key : transportClusterKey((f.members ?? [f.key]).map((m) => typeOf.get(m)).find(Boolean));
      if (!key) continue;
      const id = `${f.board}\u0001${key}`;
      groups.set(id, [...(groups.get(id) ?? []), f]);
    }
    const summary: MergeSummary = { groups: [], absorbed: 0 };
    const at = this.now().toISOString();
    // 合并后频次变了：收益 = 频次 × 损耗档，沿用原来判的损耗档重算，别出现「标题说 19 次、账上按 11 次算」
    const refreshBenefit = (root: Finding, total: number) => {
      const ris = root.roi;
      if (!ris || total <= 0 || ris.occurrences === total) return;
      const benefit = Math.max(1, total) * ris.lossTier;
      root.roi = { ...ris, occurrences: total, benefit, ...(ris.costTier !== undefined ? { roi: roiOf(benefit, ris.costTier) } : {}) };
    };
    // 第二遍：跨板块同源（一次部署窗口里的传输层报错）按时间窗再聚一层，不限板块、不限类型
    const windowOf = new Map<string, number>();
    for (const t of this.deps.traceFindings()) windowOf.set(t.fingerprint, Date.parse(t.lastSeen));
    const waiting = store.state.findings.filter((f) => !f.parentId && (f.result === "awaiting-human" || f.result === "failed") && !awaitingDeploy(f)
      && (!opts.board || f.board === opts.board));
    // 只有传输层结论参与跨板块同源：它们是「一次部署切换打在所有页面上」的产物
    const span = (f: Finding) => {
      const keys = [f.key, ...(f.members ?? [])];
      const types = keys.map((k) => transportTypeOfKey(k) ?? typeOf.get(k)).filter((t): t is string => !!t && isTransportType(t));
      const lastAt = keys.map((k) => windowOf.get(k)).filter((n): n is number => typeof n === "number" && Number.isFinite(n));
      const impactLast = f.impact?.lastSeen ? Date.parse(f.impact.lastSeen) : NaN;
      const end = [...lastAt, impactLast].filter((n) => Number.isFinite(n));
      const impactFirst = f.impact?.firstSeen ? Date.parse(f.impact.firstSeen) : NaN;
      return {
        board: f.board, type: isIncidentKey(f.key) ? types[0] : types[0],
        // 没有首见时间就拿最近出现的时间当窗口点（同一批报错都在最近一次部署之后）
        ...(Number.isFinite(impactFirst) ? { start: impactFirst } : end.length ? { start: Math.min(...end) } : {}),
        ...(end.length ? { end: Math.max(...end) } : {})
      };
    };
    for (const c of incidentClusters(waiting, span)) {
      const list = c.items.filter((f) => !f.parentId);
      if (list.length < 2) continue;
      const boards = new Set(list.map((f) => f.board));
      if (boards.size < 2) continue;
      const root = [...list].sort((a, b) => (b.members?.length ?? 0) - (a.members?.length ?? 0) || b.updatedAt.localeCompare(a.updatedAt))[0]!;
      const others = list.filter((f) => f.id !== root.id);
      const types = [...new Set(list.map((f) => transportTypeOfKey(f.key)).filter(Boolean))];
      root.key = incidentKey(c.at);
      root.members = [...new Set([...list.flatMap((f) => (f.members?.length ? f.members : [f.key])), ...types.map((t) => `cluster:v1|transport|${t}`)])].slice(0, 200);
      root.title = incidentTitle(boards.size, types.length, list.length);
      root.analysis.push(`跨板块同源 ${others.length} 条已并入（${[...boards].join("、")}）：${others.map((f) => `${f.board}·${f.title}`).join("；")}`);
      root.history.push({ at, result: root.result, reason: `跨板块同源 ${others.length} 条已并入这条` });
      root.updatedAt = at;
      refreshBenefit(root, list.reduce((n, f) => n + (f.impact?.occurrences ?? 0), 0));
      for (const f of others) {
        if (requiresDeployConfirm(f)) root.requireDeployConfirm = true;
        f.parentId = root.id;
        // 它自己原来并着别的条目：一并挂到新的主条目下，否则那些条目挂在「子项」下面，页面上就成了孤儿
        for (const g of store.state.findings) if (g.parentId === f.id) g.parentId = root.id;
        store.setResult(f, "no-fix", `已并入同一次事故的结论「${root.title}」，在那边一起决定`);
      }
      summary.groups.push({ board: root.board, key: root.key, title: root.title, rootId: root.id, count: list.length });
      summary.absorbed += others.length;
    }
    for (const [id, list] of groups) {
      if (list.length < 2) continue;
      const key = id.slice(id.indexOf("\u0001") + 1);
      // 已经是簇键的那条优先当主条目，其次成员最多的，再次最近的
      const rank = (f: Finding) => (transportTypeOfKey(f.key) === key ? 1000 + (f.members?.length ?? 0) : (f.members?.length ?? 0));
      const root = [...list].sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt))[0]!;
      const others = list.filter((f) => f.id !== root.id);
      // 主条目自己的原始指纹也要留着（它原本是按指纹一条的）
      const own = root.members?.length ? root.members : [root.key];
      root.key = key;
      root.members = [...new Set([...own, ...others.flatMap((f) => (f.members?.length ? f.members : [f.key]))])].slice(0, 200);
      root.title = clusterTitle(root.title, list.length);
      root.analysis.push(`合并同类 ${others.length} 条（簇键 ${key}）：${others.map((f) => f.title).join("；")}`);
      root.history.push({ at, result: root.result, reason: `同类 ${others.length} 条已并入这条` });
      root.updatedAt = at;
      for (const f of others) {
        if (requiresDeployConfirm(f)) root.requireDeployConfirm = true;
        f.parentId = root.id;
        store.setResult(f, "no-fix", `已并入同类结论「${root.title}」，在那边一起决定`);
      }
      summary.groups.push({ board: root.board, key, title: root.title, rootId: root.id, count: list.length });
      summary.absorbed += others.length;
    }
    // 第三遍：领域归并——「拿不准」的那批按同一用户现象收成一张卡（传输层的事故簇键管不到它们）
    const typeOfKey = new Map<string, string | undefined>(typeOf);
    const domainText = (f: Finding) => [f.title, f.conclusion, ...(f.members ?? []).map((m) => this.deps.traceFindings().find((t) => t.fingerprint === m)?.summary ?? "")].join("\n");
    const byDomain = new Map<DomainId, Finding[]>();
    for (const f of store.state.findings) {
      if (f.parentId || (f.result !== "awaiting-human" && f.result !== "failed") || awaitingDeploy(f)) continue;
      if (opts.board && f.board !== opts.board) continue;
      const errType = [f.key, ...(f.members ?? [])].map((k) => typeOfKey.get(k)).find(Boolean);
      const domain = domainOf({ ...(errType ? { errorType: errType } : {}), title: f.title, text: domainText(f) });
      if (!domain) continue;
      byDomain.set(domain, [...(byDomain.get(domain) ?? []), f]);
    }
    for (const [domain, list] of byDomain) {
      if (list.length < 2) continue;
      // 主条目：已经有方案（可感知的）优先，其次成员多的、影响大的，最后最近的
      const rank = (f: Finding) => (f.plan?.proposal.length ? 1000 : 0) + (f.members?.length ?? 0) * 10 + Math.min(99, f.impact?.occurrences ?? 0) / 100;
      const sorted = [...list].sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt));
      const root = sorted[0]!;
      const others = sorted.slice(1);
      const total = list.reduce((n, f) => n + (f.impact?.occurrences ?? 0), 0);
      root.members = [...new Set([...list.flatMap((f) => (f.members?.length ? f.members : [f.key])), ...sorted.map((f) => f.key)])].slice(0, 200);
      if (!root.plan?.proposal.length) root.title = domainTitle(domain, list.length, total);
      root.analysis.push(`领域归并（${DOMAIN_LABEL[domain]}）${others.length} 条：${others.map((f) => `${f.board}·${f.title}`).join("；")}`);
      root.history.push({ at, result: root.result, reason: `同领域 ${others.length} 条已并入这条，一起决定` });
      root.updatedAt = at;
      refreshBenefit(root, total);
      for (const f of others) {
        if (requiresDeployConfirm(f)) root.requireDeployConfirm = true;
        f.parentId = root.id;
        for (const g of store.state.findings) if (g.parentId === f.id) g.parentId = root.id;
        store.setResult(f, "no-fix", `已并入同领域结论「${root.title}」，在那边一起决定`);
      }
      summary.groups.push({ board: root.board, key: `domain:${domain}`, title: root.title, rootId: root.id, count: list.length });
      summary.absorbed += others.length;
    }
    if (summary.groups.length) store.mutate(() => undefined);
    return summary;
  }

  /* ------------------------------ 通知 ------------------------------ */

  /**
   * 每周一次的「待你决定」汇总（北京时间周一 9 点后，随 5 分钟对账发出，一周只发一条）：
   * 待审结论是一条条攒起来的，每晚汇总只说当晚新增；这里把积压摆在一起——多少条、哪些板块、多少条等了一周以上、建议先看哪几条，
   * 让人一次集中决定，而不是被每晚的通知零敲碎打。只读现有结论，不改任何结论，也不替人决定。
   */
  flushWeeklyDecisionDigest(): boolean {
    const { store } = this.deps;
    const now = this.now();
    const parts = beijingParts(now);
    if (!parts || parts.weekday !== WEEKLY_DECISION_DAY || parts.hour < 9 || this.isRunning()) return false;
    const date = beijingDateKey(now);
    if (store.state.weeklyDecisionDigest?.date === date) return false;
    const waiting = store.state.findings.filter((f) => !f.parentId && f.result === "awaiting-human" && !f.resultReason.startsWith(QUEUE_PREFIX));
    store.mutate((s) => { s.weeklyDecisionDigest = { date, total: waiting.length }; });
    if (!waiting.length) return false;
    const stale = waiting.filter((f) => now.getTime() - Date.parse(waitingSince(f)) >= STALE_DECISION_DAYS * 86_400_000);
    const deploy = waiting.filter(awaitingDeploy);
    const proposals = waiting.filter((f) => f.proposalOnly && !awaitingDeploy(f));
    const byBoard = new Map<string, number>();
    for (const f of waiting) { const name = boardById(f.board)?.name ?? f.board; byBoard.set(name, (byBoard.get(name) ?? 0) + 1); }
    const boards = [...byBoard.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    // 建议先看：已经修好只差确认部署的排最前（点一下就有结果），其余按分析账 ROI、影响次数
    const top = [...waiting].sort((a, b) =>
      Number(awaitingDeploy(b)) - Number(awaitingDeploy(a)) || (b.roi?.roi ?? 0) - (a.roi?.roi ?? 0) || (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0) || a.id.localeCompare(b.id)).slice(0, 3);
    const lines = [
      `分布：${boards.slice(0, 4).map(([name, n]) => `${name} ${n} 条`).join("、")}${boards.length > 4 ? ` 等 ${boards.length} 个板块` : ""}。`,
      [deploy.length ? `修好只等你确认部署 ${deploy.length} 条` : "", proposals.length ? `经验升级提议 ${proposals.length} 条` : "", stale.length ? `等了超过 ${STALE_DECISION_DAYS} 天 ${stale.length} 条` : ""].filter(Boolean).join("；"),
      `建议先看：${top.map((f) => `「${clip(f.title, 30)}」${awaitingDeploy(f) ? "（确认部署）" : ""}`).join("；")}`,
      "不想修的直接点「不修复」：界面类会记成先例，同类问题以后不再出方案。"
    ].filter(Boolean);
    this.deps.notify({
      id: `self-heal:weekly-decisions:${date}`, href: PENDING_HREF,
      title: `本周待你决定 ${waiting.length} 条${stale.length ? `，${stale.length} 条等了超过 ${STALE_DECISION_DAYS} 天` : ""}`,
      body: lines.join("\n")
    });
    return true;
  }

  private publishResult(f: Finding): void {
    const board = boardById(f.board)?.name ?? f.board;
    this.deps.notify({ id: `self-heal:${f.id}:${f.result}`, title: `自愈 · ${board} · ${RESULT_LABEL[f.result]}`, body: `${f.title}\n${f.resultReason}`, ...(f.result === "awaiting-human" || f.result === "failed" ? { href: PENDING_HREF } : {}) });
  }

  /** 对账得出单条结论变化：夜检期间收进汇总；定时夜检开的自动修复静默归入当晚 1 条汇总；指标触发 / 人工操作照常即时发。 */
  private emitFindingResult(f: Finding, collectNotes?: Array<{ id: string; text: string }>): void {
    if (this.canContinueAfterApproval(f) || aiDeciding(f)) return;
    const board = boardById(f.board)?.name ?? f.board;
    if (collectNotes) {
      collectNotes.push({ id: f.id, text: `${board} · ${RESULT_LABEL[f.result]}：${f.title}` });
      return;
    }
    if (f.notifyOrigin === "nightly") return;
    this.publishResult(f);
  }

  /** 只通知新出现的人工决定或修复结果变化；重复命中留在检查记录与日报。 */
  private notifyMetricRun(runId: string, checks: Map<BoardId, Check>, before: Map<string, string>): void {
    const findings = [...checks.values()].flatMap((c) => c.findingIds).map((id) => this.store.finding(id)).filter((f): f is Finding => !!f && !f.parentId);
    const changed = findings.filter((f) => before.get(f.id) !== JSON.stringify([f.result, needsHuman(f), awaitingDeploy(f)]));
    const need = changed.filter(needsHuman);
    const results = changed.filter((f) => f.result === "fixed" || f.result === "failed");
    if (!need.length && !results.length) return;
    const backlog = this.store.state.findings.filter(needsHuman).length;
    const fresh = [...checks.values()].reduce((n, c) => n + (c.newItems ?? 0), 0);
    const absorbed = [...checks.values()].reduce((n, c) => n + (c.absorbed ?? 0), 0);
    this.deps.notify({
      id: `self-heal:run:${runId}`,
      ...(need.length ? { href: PENDING_HREF } : {}),
      title: need.length ? `指标自愈检测完成，${need.length} 条需要你审核` : "指标自愈检测完成",
      body: `指标触发这一轮：新增待处理 ${fresh} 条（新建 ${fresh} 条结论${absorbed ? `，${absorbed} 条已知同类已挂到已有结论` : ""}）；已修复 ${findings.filter((f) => f.result === "fixed").length}，修复中 ${findings.filter((f) => f.result === "fixing").length}，待人类审核 ${need.length}${backlog > need.length ? `（累计 ${backlog} 条）` : ""}。${need.length ? `\n待审核：${need.slice(0, 5).map((f) => `${f.title}（${clip(f.resultReason, 60)}）`).join("；")}` : ""}`
    });
  }

  private readRegressionStatus(): NightlyRegressionStatus | null {
    if (!this.deps.nightlyRegression) return null;
    try { return this.deps.nightlyRegression() ?? null; }
    catch { return null; }
  }

  private regressionVerdict(status: NightlyRegressionStatus | null, date: string, now: Date): { done: boolean; kind: "unavailable" | "passed" | "failed" | "retrying" | "running" | "waiting" | "missed"; text: string } {
    if (!status) return { done: true, kind: "unavailable", text: "" };
    if (status.lastRunDate === date && status.state === "passed") {
      const sha = (status.sha ?? "").slice(0, 7);
      const detail = [sha, status.summary].filter(Boolean).join("，");
      return { done: true, kind: "passed", text: `每晚全部测试：通过${detail ? `（${detail}）` : ""}` };
    }
    const hour = beijingParts(now)?.hour ?? 0;
    if (status.lastAttemptDate === date && status.state === "failed") {
      const tries = status.attemptsToday ?? 1;
      if (tries >= REGRESSION_MAX_ATTEMPTS || hour >= REGRESSION_WINDOW_END_HOUR) {
        const detail = status.summary ? `，${clip(status.summary, 160)}` : "";
        return { done: true, kind: "failed", text: `每晚全部测试：失败（尝试 ${tries} 次${detail}，已投给自愈）` };
      }
      return { done: false, kind: "retrying", text: `每晚全部测试：第 ${tries} 次失败，等待重试` };
    }
    if (status.state === "running") return { done: false, kind: "running", text: "每晚全部测试：运行中" };
    if (hour >= REGRESSION_WINDOW_END_HOUR) return { done: true, kind: "missed", text: "每晚全部测试：今天凌晨窗口未完成" };
    return { done: false, kind: "waiting", text: "每晚全部测试：等待运行" };
  }

  private isInterruptedSession(f: Finding): boolean {
    if (f.result !== "fixing") return false;
    const task = [...f.tasks].reverse().find((t) => t.type === "session");
    return task?.status === "interrupted";
  }

  /** 登记本轮夜检的待发汇总；若本轮没开自动修复且不需要等全部测试，立刻合并发出 1 条。 */
  private queueNightlyDigest(
    runId: string,
    checks: Map<BoardId, Check>,
    trigger: "schedule" | "catch-up" | "manual",
    launchedIds: string[],
    reconciledNotes: Array<{ id: string; text: string }>,
    coverageAlerts: string[]
  ): void {
    // 防止上一轮极罕见残留的未发汇总被新的一轮覆盖丢掉
    if (this.store.state.pendingDigest) this.flushPendingDigest({ force: true });
    const now = this.now();
    const date = beijingDateKey(now);
    const findingIds = [...new Set([...[...checks.values()].flatMap((c) => c.findingIds), ...launchedIds])];
    const findingSet = new Set(findingIds);
    const trackedFindingIds = findingIds.filter((id) => {
      const f = this.store.finding(id);
      return !!f && !f.parentId && (f.result === "fixing" || f.result === "evaluating");
    });
    const fresh = [...checks.values()].reduce((n, c) => n + (c.newItems ?? 0), 0);
    const absorbed = [...checks.values()].reduce((n, c) => n + (c.absorbed ?? 0), 0);
    const deadlineMs = trigger === "manual"
      ? now.getTime() + DIGEST_FALLBACK_WAIT_MS
      : Math.max(beijingRunToday(now, DIGEST_DEADLINE_HOUR, 0).getTime(), now.getTime() + DIGEST_FALLBACK_WAIT_MS);
    const digest: PendingDigest = {
      runId, date, trigger,
      createdAt: now.toISOString(),
      deadlineAt: new Date(deadlineMs).toISOString(),
      waitRegression: trigger !== "manual" && this.readRegressionStatus() !== null,
      fresh, absorbed, findingIds, trackedFindingIds,
      reconciledNotes: reconciledNotes.filter((n) => !findingSet.has(n.id)).map((n) => n.text),
      coverageAlerts: [...coverageAlerts]
    };
    this.store.mutate((s) => { s.pendingDigest = digest; });
    this.flushPendingDigest();
  }

  /**
   * 检查待发汇总是否已经满足「修复全跑完 + 当天全部测试全跑完（或到兜底时间）」；满足就发 1 条汇总并清掉挂起状态。
   * 也会覆盖「昨晚无新增报错跳过夜检，但每晚全部测试已出结果」的场景：同样发 1 条合并汇总，不再单独发测试通知。
   */
  flushPendingDigest(opts: { force?: boolean } = {}): boolean {
    const { store } = this.deps;
    store.refresh();
    const now = this.now();
    const digest = store.state.pendingDigest;
    if (digest) {
      const tracked = digest.trackedFindingIds.map((id) => store.finding(id)).filter((f): f is Finding => !!f && !f.parentId);
      const interrupted = tracked.filter((f) => this.isInterruptedSession(f));
      const stillRunning = tracked.filter((f) => (f.result === "fixing" || f.result === "evaluating") && !this.isInterruptedSession(f));
      const reg = digest.waitRegression ? this.regressionVerdict(this.readRegressionStatus(), digest.date, now) : { done: true, kind: "unavailable" as const, text: "" };
      const timedOut = now.getTime() >= Date.parse(digest.deadlineAt);
      if (!opts.force && !timedOut && (stillRunning.length > 0 || !reg.done)) return false;

      const findings = digest.findingIds.map((id) => store.finding(id)).filter((f): f is Finding => !!f && !f.parentId);
      const need = findings.filter((f) => f.result === "awaiting-human");
      const fixed = findings.filter((f) => f.result === "fixed");
      const noFix = findings.filter((f) => f.result === "no-fix");
      const failed = findings.filter((f) => f.result === "failed");
      const backlog = store.state.findings.filter((f) => !f.parentId && f.result === "awaiting-human").length;
      const head = digest.trigger === "manual" ? "报错夜检完成" : "每晚自愈完成";
      const who = digest.trigger === "manual" ? "手动" : "夜间";
      const title = need.length
        ? `${head}，${need.length} 条需要你审核`
        : reg.kind === "failed"
          ? `${head} · 全部测试失败`
          : reg.kind === "missed"
            ? `${head} · 全部测试未完成`
            : failed.length
              ? `${head}，${failed.length} 条处理失败`
              : head;
      const summaryLine = `${who}这一轮：新增待处理 ${digest.fresh} 条（新建 ${digest.fresh} 条结论${digest.absorbed ? `，${digest.absorbed} 条已知同类已挂到已有结论` : ""}）；已修复 ${fixed.length}，不修复 ${noFix.length}，待人类审核 ${need.length}${backlog > need.length ? `（累计 ${backlog} 条）` : ""}${failed.length ? `，失败 ${failed.length}` : ""}${interrupted.length ? `，额度中断等待续跑 ${interrupted.length}` : ""}${stillRunning.length ? `，仍在处理 ${stillRunning.length}` : ""}。`;
      const fixDetails = tracked.map((f) => {
        if (this.isInterruptedSession(f)) return `额度等待续跑「${f.title}」`;
        if (f.result === "fixing" || f.result === "evaluating") return `处理中「${f.title}」`;
        const extra = f.result === "awaiting-human" && awaitingDeploy(f) ? "（等你确认部署）" : "";
        return `${RESULT_LABEL[f.result]}「${f.title}」${extra}`;
      });
      const lines = [
        summaryLine,
        fixDetails.length ? `自动修复：${fixDetails.join("；")}` : "",
        need.length ? `待审核：${need.slice(0, 5).map((f) => f.title).join("；")}${need.length > 5 ? ` 等 ${need.length} 条` : ""}` : "",
        reg.text,
        digest.reconciledNotes.length ? `顺带对账：${digest.reconciledNotes.slice(0, 5).join("；")}` : "",
        digest.coverageAlerts.length ? `报错采集告警：${digest.coverageAlerts.join("；")}` : ""
      ].filter(Boolean);
      const needAction = need.length > 0 || failed.length > 0;
      // 定时夜检不再单独发通知：全部测试结果和采集告警记下来，并进早上 9 点的日报；手动夜检照常回一条
      if (digest.trigger === "manual") this.deps.notify({
        id: `self-heal:run:${digest.runId}`,
        ...(needAction ? { href: PENDING_HREF } : {}),
        title,
        body: lines.join("\n")
      });
      store.mutate((s) => {
        delete s.pendingDigest;
        if (digest.trigger !== "manual") {
          s.lastDigestDate = digest.date;
          s.lastNightly = { date: digest.date, at: now.toISOString(), ...(reg.text ? { tests: reg.text } : {}), ...(digest.coverageAlerts.length ? { coverageAlerts: digest.coverageAlerts } : {}) };
        }
      });
      return true;
    }

    // 昨晚夜检因「没有新增待处理报错」跳过，但当天的每晚全部测试已出结果：合为当晚 1 条自愈汇总发出
    if (this.isRunning()) return false;
    const today = beijingDateKey(now);
    const todayDueMs = beijingRunToday(now, SCHEDULE_HOUR, SCHEDULE_MINUTE).getTime();
    if (now.getTime() < todayDueMs || store.state.lastDigestDate === today) return false;
    if (store.state.lastRunAt && Date.parse(store.state.lastRunAt) >= todayDueMs) return false;
    const skippedToday = (store.state.skips ?? []).some((s) => s.trigger !== "manual" && s.reason === "nothing-pending" && Date.parse(s.at) >= todayDueMs)
      || (!!store.state.lastPending && store.state.lastPending.total === 0 && Date.parse(store.state.lastPending.at) >= todayDueMs);
    if (!skippedToday) return false;
    const reg = this.regressionVerdict(this.readRegressionStatus(), today, now);
    if (!reg.done || reg.kind === "unavailable") return false;
    // 昨晚没有新增待处理报错：不单独发通知，全部测试结果并进早上 9 点的日报
    store.mutate((s) => { s.lastDigestDate = today; s.lastNightly = { date: today, at: now.toISOString(), ...(reg.text ? { tests: reg.text } : {}) }; });
    return true;
  }

  /* ------------------------------ 给页面 ------------------------------ */

  overview(): Record<string, unknown> {
    const now = this.now();
    const summaries = this.store.boardSummaries();
    this.store.refresh();
    return {
      running: this.running !== null, stalled: !!(this.inflight && !this.running),
      scheduleHour: SCHEDULE_HOUR, scheduleMinute: SCHEDULE_MINUTE, nextRunAt: nextBeijingRunAt(now, SCHEDULE_HOUR, SCHEDULE_MINUTE).toISOString(),
      /** 今天该跑的那次（北京时间 03:00）：过了还没跑就拿它判断补跑 */
      todayDueAt: beijingRunToday(now, SCHEDULE_HOUR, SCHEDULE_MINUTE).toISOString(),
      maxAutoFixPerRun: this.deps.maxAutoFix ?? this.budget(now).sessions.limit, lastRunAt: this.store.state.lastRunAt ?? null,
      /** 今天的预算用量（模型调用费 / 修复会话 / 订阅额度留给你的比例） */
      budget: this.budget(now),
      /** 最近一份日报的日期与一句话（首页「日报」入口用） */
      dailyReport: (() => { const r = (this.store.state.dailyReports ?? []).at(-1); return r ? { date: r.date, headline: r.headline } : null; })(),
      /** 每日体检：最近 14 轮（一级页列表，最新在前） */
      rounds: this.rounds(14),
      /** 最近一次「跑 / 不跑」的判定（页面显示“现在有没有要分析的”） */
      pending: this.store.state.lastPending ?? null,
      /** 最近一次没跑的原因（不发通知，但页面要说清） */
      lastSkip: this.store.lastSkip() ?? null,
      backlog: this.store.state.findings.filter(inBacklog).length,
      /** 积压按动作分类（首页头条副标题与「等你决定」页的三组同一口径） */
      backlogGroups: backlogGroupsOf(this.store.state.findings.filter(inBacklog)),
      /** 同一批积压按六层分（首页「现在怎么样」每层的待决定数），各层相加等于三类之和 */
      backlogLayers: backlogLayersOf(this.store.state.findings.filter(inBacklog)),
      /** 积压里「修复已提交、等你点确认部署」的条数：它们不属于任何一轮的结论，每日体检里看不到，要在顶部单独提醒 */
      backlogDeploy: this.store.state.findings.filter((f) => !f.parentId && awaitingDeploy(f)).length,
      migratedAt: this.store.state.migratedAt ?? null,
      /** 修复效果（近 14 天上线的修复）：修了有没有用 */
      fixEffect: this.fixEffect(now),
      /** 第 1 层「主机进程自愈」实时快照（com.pi-agent.web 进程守护 + 硬盘容量守护） */
      hostGuard: this.hostGuardSnapshot(),
      /** 第 5 层「指标自愈」实时水位快照（CI 部署近 20 次 + 会话缓存近 5 次） */
      metrics: this.metricsSnapshot(),
      /** 第 2 层「UI 自愈」巡检快照（限额、待查排队与最近巡检明细） */
      uiReview: this.uiReviewSnapshot(),
      boards: BOARDS.map((b) => {
        const s = summaries.find((x) => x.board === b.id)!;
        return { ...b, settings: this.store.state.settings.boards[b.id] ?? {}, lastCheck: s.lastCheck ?? null, open: s.open, total: s.total };
      })
    };
  }

  /**
   * 修复效果：近 FIX_EFFECT_DAYS 天上线过修复的结论里，多少已验证（观察期内没再出现）、多少还在观察、多少复发过。
   * 一条结论修过多次只算一条；复发后又修好的同时算「复发」，按当前状态归到观察中 / 已验证。
   */
  fixEffect(now: Date = this.now()): { days: number; shipped: number; verified: number; observing: number; recurred: number } {
    const from = now.getTime() - FIX_EFFECT_DAYS * 86_400_000;
    const out = { days: FIX_EFFECT_DAYS, shipped: 0, verified: 0, observing: 0, recurred: 0 };
    for (const f of this.store.state.findings) {
      if (f.parentId || !f.verify || Date.parse(f.verify.since) < from) continue;
      out.shipped++;
      if (f.verify.status === "recurred" || (f.recurrences ?? 0) > 0) out.recurred++;
      if (f.result === "fixed" && f.verify.status === "verified") out.verified++;
      else if (f.result === "fixed" && f.verify.status === "observing") out.observing++;
    }
    return out;
  }

  /**
   * 每日体检列表：一轮一行，最新在前。
   * 只读聚合（checks + findings），不另存统计——老数据也能直接列出，不出现「改版前的轮次看不见」。
   */
  rounds(limit = 14): SelfHealRound[] {
    this.store.refresh();
    const findings = new Map(this.store.state.findings.map((f) => [f.id, f]));
    const groups = new Map<string, Check[]>();
    for (const c of this.store.state.checks) {
      // 一次性迁移造出来的 check 不是一轮夜检，不该出现在体检列表里
      if (!c.runId || c.runId === "migrate") continue;
      groups.set(c.runId, [...(groups.get(c.runId) ?? []), c]);
    }
    return [...groups.entries()].map(([id, checks]) => {
      const startedAt = checks.reduce((a, c) => (!a || c.startedAt < a ? c.startedAt : a), "");
      const finishedAt = checks.every((c) => !!c.finishedAt) ? checks.reduce((a, c) => (c.finishedAt! > a ? c.finishedAt! : a), "") : null;
      return roundOf(id, checks, findings, this.uiReviewForRun(id, startedAt, finishedAt));
    })
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, Math.max(1, limit));
  }

  /** 二级：这一轮的结论与决定（决策清单 + 已修好 + 这一轮怎么跑的）。 */
  roundDetail(runId: string): Record<string, unknown> {
    this.store.refresh();
    const checks = this.store.state.checks.filter((c) => c.runId === runId);
    if (!checks.length) throw new SelfHealError("没有这一轮的记录", "ROUND_NOT_FOUND", 404);
    const findings = new Map(this.store.state.findings.map((f) => [f.id, f]));
    const children = new Map<string, Finding[]>();
    for (const f of this.store.state.findings) if (f.parentId) children.set(f.parentId, [...(children.get(f.parentId) ?? []), f]);
    const startedAt = checks.reduce((a, c) => (!a || c.startedAt < a ? c.startedAt : a), "");
    const finishedAt = checks.every((c) => !!c.finishedAt) ? checks.reduce((a, c) => (c.finishedAt! > a ? c.finishedAt! : a), "") : null;
    const uiReview = this.uiReviewForRun(runId, startedAt, finishedAt);
    const round = roundOf(runId, checks, findings, uiReview);
    // 判定快照只留最近一次：是最近一轮才把它挂上，别把今晚的判定安到前天的轮次上
    const latest = this.rounds(1)[0]?.runId === runId ? this.store.state.lastPending ?? null : null;
    return {
      round,
      doctors: [...checks.flatMap((c) => c.doctors ?? []), ...(uiReview?.reviewed.flatMap((e) => e.doctor ? [e.doctor] : []) ?? []),
        ...[...new Set(checks.flatMap((c) => c.findingIds))].flatMap((id) => {
          const f = findings.get(id); return (f?.doctors ?? []).map((d) => {
            const out = d.sessionId ? this.deps.inspectSession(d.sessionId) : undefined;
            return { ...d, findingId: id, ...(out?.model ? { model: out.model } : {}), ...(out?.effort ? { effort: out.effort } : {}), ...(out?.runtime ? { runtime: out.runtime } : {}), ...(out ? { status: out.active ? "running" : out.lastTurn === "completed" ? "ok" : "failed" } : {}) };
          });
        })],
      pending: latest,
      uiReview,
      maxAutoFixPerRun: this.deps.maxAutoFix ?? this.budget().sessions.limit,
      // 待决定在前：先按影响，再按分析账 ROI（和人平时「先修哪条」的判断顺序一致）
      findings: [...new Set(checks.flatMap((c) => c.findingIds))]
        .map((id) => findings.get(id)).filter((f): f is Finding => !!f && !f.parentId)
        .sort((a, b) => rankWaiting(b) - rankWaiting(a) || (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0) || (b.roi?.roi ?? -1) - (a.roi?.roi ?? -1))
        .map((f) => ({
          ...f, boardName: boardById(f.board)?.name ?? f.board,
          // 修完等你确认部署的那类：按钮是「确认部署 / 不上线」，与板块详情同一口径
          deployReady: awaitingDeploy(f), ...this.deployFields(f),
          children: (children.get(f.id) ?? []).map(childView)
        })),
      checks: checks.map((c) => ({
        board: c.board, boardName: boardById(c.board)?.name ?? c.board, status: c.status, startedAt: c.startedAt, finishedAt: c.finishedAt,
        scanned: c.scanned, newItems: c.newItems ?? 0, absorbed: c.absorbed ?? 0, ignored: c.ignored,
        summary: c.summary, costUsd: c.costUsd, roi: c.roi ?? null
      }))
    };
  }

  /** 二级「等你决定」汇总页：所有板块还等你办的结论（含「确认部署 / 部署未上线 / 待审核 / 处理失败」）。 */
  pendingDecisions(): Record<string, unknown> {
    this.store.refresh();
    const children = new Map<string, Finding[]>();
    for (const f of this.store.state.findings) if (f.parentId) children.set(f.parentId, [...(children.get(f.parentId) ?? []), f]);
    const findings = this.store.state.findings
      .filter(inBacklog)
      .sort((a, b) => Number(awaitingDeploy(b)) - Number(awaitingDeploy(a)) || (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0) || (b.roi?.roi ?? -1) - (a.roi?.roi ?? -1) || b.updatedAt.localeCompare(a.updatedAt))
      .map((f) => ({
        ...f,
        boardName: boardById(f.board)?.name ?? f.board,
        waitingSince: waitingSince(f),
        deployReady: awaitingDeploy(f), ...this.deployFields(f),
        children: (children.get(f.id) ?? []).map(childView)
      }));
    const deployCount = findings.filter((f) => f.deployReady).length;
    // 处理中（修复会话在跑 / 在部署 / 多模型评估）：不要你操作，但页面要让人看得见它走到了哪一步
    const inProgress = this.store.state.findings
      .filter((f) => !f.parentId && (f.result === "fixing" || (f.result === "evaluating" && f.uiPreview?.status !== "generating") || aiDeciding(f)))
      .sort((a, b) => Number(deployingOf(b)) - Number(deployingOf(a)) || b.updatedAt.localeCompare(a.updatedAt))
      .map((f) => ({
        ...f,
        boardName: boardById(f.board)?.name ?? f.board,
        deployReady: false, ...this.deployFields(f),
        children: (children.get(f.id) ?? []).map(childView)
      }));
    // 修复已上线、还在观察期：不要你操作，期满没再出现就记已验证
    const observing = this.store.state.findings
      .filter((f) => !f.parentId && f.result === "fixed" && f.verify?.status === "observing")
      .sort((a, b) => (b.verify?.since ?? "").localeCompare(a.verify?.since ?? ""))
      .map((f) => ({ id: f.id, title: f.title, board: f.board, boardName: boardById(f.board)?.name ?? f.board, source: f.source, since: f.verify!.since, until: f.verify!.until, recurrences: f.recurrences ?? 0 }));
    // 排到下一轮的（预算 / 名额用完、评审模型暂不可用）：不要你操作，平台明天自动接着处理
    const queued = this.store.state.findings
      .filter((f) => !f.parentId && isQueued(f))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((f) => ({ id: f.id, title: f.title, board: f.board, boardName: boardById(f.board)?.name ?? f.board, reason: f.resultReason.slice(QUEUE_PREFIX.length), updatedAt: f.updatedAt }));
    return { total: findings.length, deployCount, staleDays: STALE_DECISION_DAYS, groups: backlogGroupsOf(this.store.state.findings.filter(inBacklog)), uiPause: this.uiPause(), findings, inProgress, observing, queued };
  }

  boardDetail(id: BoardId, limit = 30): Record<string, unknown> {
    this.store.refresh();
    const def = boardById(id)!;
    const checks = this.store.state.checks.filter((c) => c.board === id).slice(-limit).reverse();
    const findings = new Map(this.store.state.findings.map((f) => [f.id, f]));
    const children = new Map<string, Finding[]>();
    for (const f of this.store.state.findings) if (f.parentId) children.set(f.parentId, [...(children.get(f.parentId) ?? []), f]);
    const flaky = this.deps.flaky;
    return {
      board: def, settings: this.store.state.settings.boards[id] ?? {}, ignore: this.store.state.settings.ignore.filter((r) => r.board === id),
      // 现在还等你办的结论（待审核 / 处理失败 / 等你确认部署）：不管它出在哪一次检查里都列在页面顶部，
      // 否则老检查里的结论得一层层点进历史才找得到，页面上看起来「全都已处理」
      open: this.store.state.findings.filter((f) => f.board === id && !f.parentId && (f.result === "awaiting-human" || f.result === "failed" || f.uiPreview?.status === "generating"))
        .sort((a, b) => (b.impact?.occurrences ?? 0) - (a.impact?.occurrences ?? 0) || (b.roi?.roi ?? -1) - (a.roi?.roi ?? -1) || b.updatedAt.localeCompare(a.updatedAt))
        .map((f) => ({ ...f, boardName: def.name, deployReady: awaitingDeploy(f), ...this.deployFields(f), children: (children.get(f.id) ?? []).map(childView) })),
      // 已并入的同类结论只作为子项挂在主条目下，不再单独列一遍
      checks: checks.map((c) => ({
        ...c,
        // 待处理的按分析账 ROI 从高到低排（人先看性价比高的那条），其余按最近更新
        findings: c.findingIds.map((fid) => findings.get(fid)).filter((f): f is Finding => !!f && !f.parentId)
          .sort((a, b) => rankWaiting(b) - rankWaiting(a) || (b.roi?.roi ?? -1) - (a.roi?.roi ?? -1) || b.updatedAt.localeCompare(a.updatedAt))
          .map((f) => ({ ...f, deployReady: awaitingDeploy(f), ...this.deployFields(f), children: (children.get(f.id) ?? []).map(childView) }))
      })),
      // 门禁自动隔离：只读状态块（同一文件反复被隔离才有结论，见 flakyRules）
      ...(flaky && id === "ci-deploy" ? { flaky: flaky().status } : {})
    };
  }

  /* ------------------------------ 迁移旧的 debug 待办 ------------------------------ */

  /** 一次性迁移入口：读旧数据 → 转结论 → 删旧待办（先备份 JSON）。已迁移过就拒绝重复执行。 */
  async migrateDebug(): Promise<{ findings: number; deleted: number; backup: string[]; merged: MergeSummary }> {
    if (this.store.state.migratedAt) throw new SelfHealError("已经迁移过了，不需要重复执行", "MIGRATION_DONE", 409);
    const legacy = await this.deps.legacyDebug?.();
    if (!legacy) throw new SelfHealError("没有接上旧待办的读取", "MIGRATION_OFF", 404);
    return this.migrateDebugNotes(legacy);
  }


  /**
   * 一次性迁移：把旧「平台 / debug」待办里还有用的线索变成自愈结论，然后删掉那些待办。
   * 只迁「值得修 / 建议修复 / 拿不准」的，已处理或已判不修的跳过；迁移不自动开修复会话，全部交给人。
   */
  async migrateDebugNotes(legacy: { stats: LegacyStat[]; findings: LegacyFinding[]; cache?: LegacyCacheAlert[]; noteIds: string[] }): Promise<{ findings: number; deleted: number; backup: string[]; merged: MergeSummary }> {
    if (this.store.state.migratedAt) throw new SelfHealError("已经迁移过了，不需要重复执行", "MIGRATION_DONE", 409);
    const backup = (["notes", "note-categories", "error-stats-state", "diagnostics-findings", "cache-alerts-index"] as const)
      .map((n) => this.deps.backup?.(n)).filter((p): p is string => !!p);
    const now = this.now();
    const items: IntakeItem[] = [];
    for (const s of legacy.stats) {
      const a = s.assessment;
      if (!a || a.verdict === "skip") continue;
      items.push(statsItem(s.fingerprint, a, s.rule));
    }
    for (const f of legacy.findings) {
      if (!f.triage || !["fix_proposed", "uncertain", "triage_failed"].includes(f.status)) continue;
      const t = f.triage;
      items.push({
        board: boardOfTrace(f.component, f.errorType, t.title), source: "trace", key: f.fingerprint,
        title: t.title.slice(0, 60), verdict: t.verdict === "fix" ? (t.confidence === "low" ? "unsure" : "do") : t.verdict === "no_fix" ? "skip" : "unsure",
        confidence: t.confidence, reason: t.likelyCause,
        plan: { title: t.title, rootCause: t.likelyCause, impact: t.impact, proposal: t.solution, benefit: t.benefit, cost: "未评估", risk: t.risk, acceptance: t.acceptance },
        analysis: [`链路指纹：${f.fingerprint}`, `现象：${t.symptom}`, `可能原因：${t.likelyCause}`, `影响：${t.impact}`, ...(t.solution.length ? [`方案：${t.solution.join("；")}`] : []), ...(f.firstSeen ? [`最近 7 天 ${f.occurrences} 次 / ${f.sessions} 个浏览会话`] : []), "来源：从旧的「平台 / debug」待办迁入"]
      });
    }
    if (!legacy.cache) items.push(...this.cacheCandidates(now));
    for (const c of legacy.cache ?? []) {
      items.push({
        board: "runtime", source: "cache", key: `cache:${c.dedupKey}`, title: c.title, verdict: "do", confidence: "high", reason: c.reason,
        plan: { title: c.title, rootCause: c.reason, impact: "上下文缓存命中率下降，同样的对话更贵更慢", proposal: [], benefit: "恢复缓存命中率", cost: "未评估", risk: "", acceptance: [] },
        analysis: [...c.analysis, "来源：从旧的「平台 / debug」待办迁入"]
      });
    }
    const byBoard = new Map<BoardId, Check>();
    const created: Finding[] = [];
    for (const item of items) {
      if (this.reusableFor(item, now)) continue;
      if (item.source === "cache" && this.metricSuppression(item, now, { checkCooldown: false })) continue;
      const check = byBoard.get(item.board) ?? {
        id: `migrate-${item.board}`, runId: "migrate", board: item.board, trigger: "manual" as const, startedAt: now.toISOString(),
        status: "running" as const, scanned: 0, ignored: 0, summary: "", findingIds: [], costUsd: 0
      };
      byBoard.set(item.board, check);
      const { finding } = await this.handle(item, check, now, { analyses: ROI_TOP_INPUT }, 0, false);
      if (!check.findingIds.includes(finding.id)) check.findingIds.push(finding.id);
      created.push(finding);
    }
    const finishedAt = now.toISOString();
    for (const c of byBoard.values()) {
      c.status = "ok"; c.finishedAt = finishedAt;
      c.summary = `从旧的「平台 / debug」待办迁入 ${c.findingIds.length} 条结论，等你决定`;
    }
    this.store.mutate((s) => { s.checks.push(...byBoard.values()); s.migratedAt = finishedAt; });
    // 旧待办本来就是按指纹一条条攒下来的：迁完立即按簇键合并同类，别让人一次面对几十条重复结论
    const merged = this.mergeClusters();
    const deleted = this.deps.deleteNotes?.(legacy.noteIds) ?? 0;
    this.deps.log?.(`自愈迁移：旧待办 ${legacy.noteIds.length} 条 → 结论 ${created.length} 条，合并同类 ${merged.absorbed} 条，已删待办 ${deleted} 条，备份 ${backup.length} 个文件`);
    return { findings: created.length, deleted, backup, merged };
  }
}

/* ------------------------------ 旧数据的形状（迁移用） ------------------------------ */

export interface LegacyStat { fingerprint: string; rule?: string; assessment?: Assessment }
export interface LegacyFinding {
  fingerprint: string; component?: string; errorType?: string; status: string; occurrences: number; sessions: number; firstSeen?: string;
  noteId?: string; triage?: Triage;
}
export interface LegacyCacheAlert { dedupKey: string; title: string; reason: string; analysis: string[] }

export class SelfHealError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}

/**
 * 定时与补跑：
 * - 每天北京时间 03:00 定时一次；
 * - 进程启动时如果「今天 03:00 那次还没跑过」就在 5 分钟后补一次（峰时顺延到波谷）——不拿「距上次多少小时」猜；
 * - 不在当前在线槽位时不放弃：每 2 分钟再看一次，最多 30 分钟；
 * - 一轮失败 30 分钟后自动重试一次，再失败就交给人；
 * - 跳过 / 不在服务都记进 state.skips（不发通知，但页面看得到）。
 */
export function startSelfHealScheduler(options: {
  service: SelfHealService; isServing: () => Promise<boolean>; log?: (m: string) => void; now?: () => Date; catchUpDelayMs?: number;
  peak?: (at: Date) => boolean; offPeak?: (at: Date) => Date; reconcileEveryMs?: number;
  /** 指标自愈轮询间隔（默认每 5 分钟检查 CI 部署近 20 次与连接线路 / 外部写入近 1 小时窗口，超标即时触发，带 30 分钟冷却） */ metricPollEveryMs?: number;
  /** 主机进程与硬盘容量守护轮询间隔（默认每 5 分钟） */ hostGuardPollEveryMs?: number;
  /** 启动后首次主机守护采样延迟（默认 15 秒）；传 0 跳过首次采样 */ hostGuardInitialDelayMs?: number;
  /** 失败后重试间隔（只重试一次）；测试用 */ retryDelayMs?: number;
  /** 不在线时的重看间隔与最多重看次数 */ servingRetryEveryMs?: number; servingRetryMax?: number;
}): () => void {
  const now = options.now ?? (() => new Date());
  registerPlatformScheduledTask({
    id: "self-heal-nightly", schedule: dailyBeijingSchedule(SCHEDULE_HOUR, SCHEDULE_MINUTE), app: "平台", scene: "自愈", name: "报错夜检", billing: "deepseek",
    description: "每天北京时间 03:00 汇总上次检查至今的报错，按基础板块分析：无感知小修直接安排修复，大改先多模型评估风险收益，有感知的改动出方案通知你审核；结果和历史在设置的自愈里。",
    source: "apps/web/src/self-heal/service.ts"
  });
  registerPlatformScheduledTask({
    id: "metric-self-heal", schedule: "RRULE:FREQ=MINUTELY;INTERVAL=5", app: "平台", scene: "指标自愈", name: "核心指标巡检",
    description: "每 5 分钟巡检过去 20 次 CI 部署成功率（<80%）与次均成功耗时（>10 分钟），并与会话缓存近 5 次首调命中率监控联动（累计 2 次低于基线即时触发），外部写入按 runtime 分组近 1 小时 ≥3 次独立冲突即时触发，超标立即发起指标自愈分析（同指标 30 分钟冷却）。",
    source: "apps/web/src/self-heal/metrics.ts"
  });
  registerPlatformScheduledTask({
    id: "disk-guard", schedule: "RRULE:FREQ=MINUTELY;INTERVAL=5", app: "平台", scene: "主机守护", name: "硬盘容量守护",
    description: "每 5 分钟检查主机硬盘水位：可用 < 20 GB 或使用率 ≥ 88% 时按白名单安全清理（回升至 ≥ 25 GB 且 < 85% 停止），清理后仍 < 10 GB 或 ≥ 93% 发严重告警。",
    source: "apps/web/src/self-heal/host-guard.ts"
  });
  const retryDelay = options.retryDelayMs ?? RUN_RETRY_DELAY_MS;
  const servingEvery = options.servingRetryEveryMs ?? 2 * 60_000;
  const servingMax = options.servingRetryMax ?? 15;
  let timer: NodeJS.Timeout | undefined, catchUp: NodeJS.Timeout | undefined, reconcile: NodeJS.Timeout | undefined, metricPoll: NodeJS.Timeout | undefined, hostGuardPoll: NodeJS.Timeout | undefined, hostGuardInit: NodeJS.Timeout | undefined, retry: NodeJS.Timeout | undefined, serving: NodeJS.Timeout | undefined, stopped = false;

  const fire = async (trigger: RunTrigger, state: { servingRetries: number; retried: boolean } = { servingRetries: 0, retried: false }): Promise<void> => {
    if (stopped) return;
    let servingOk = false;
    try { servingOk = await options.isServing(); } catch { servingOk = false; }
    if (!servingOk) {
      // 蓝绿切换窗口里两边都可能还不是 ready：不直接放弃，等一会再看
      if (state.servingRetries < servingMax) {
        options.log?.(`报错夜检：本进程还不是当前在线槽位，${Math.round(servingEvery / 60_000)} 分钟后再看（第 ${state.servingRetries + 1} 次）`);
        serving = setTimeout(() => { void fire(trigger, { ...state, servingRetries: state.servingRetries + 1 }); }, servingEvery);
        serving.unref?.();
        return;
      }
      const detail = `上线切换后本进程一直不是当前在线槽位（等了 ${Math.round((servingEvery * servingMax) / 60_000)} 分钟），这一轮没有跑`;
      options.service.recordSkip(trigger, "not-serving", detail);
      options.log?.(`报错夜检：${detail}`);
      return;
    }
    try {
      const r = await options.service.runNightly(trigger);
      if ("status" in r && r.status === "failed" && !state.retried) {
        options.log?.(`报错夜检失败，${Math.round(retryDelay / 60_000)} 分钟后重试一次：${r.reason ?? "未知原因"}`);
        retry = setTimeout(() => { void fire("catch-up", { servingRetries: 0, retried: true }); }, retryDelay);
        retry.unref?.();
      }
    } catch (e) { options.log?.(`报错夜检失败：${(e as Error).message}`); }
  };
  const schedule = () => {
    if (stopped) return;
    const at = nextBeijingRunAt(now(), SCHEDULE_HOUR, SCHEDULE_MINUTE);
    timer = setTimeout(() => { void fire("schedule").finally(schedule); }, Math.max(1_000, at.getTime() - now().getTime()));
    timer.unref?.();
  };
  // 补跑：只看「今天 03:00 那次跑了没有」。定在 26 小时会让漏一次变成空两天。
  const due = beijingRunToday(now(), SCHEDULE_HOUR, SCHEDULE_MINUTE);
  if (now().getTime() > due.getTime() && options.service.lastRunAt() < due.getTime()) {
    const wait = catchUpWait(now(), options.catchUpDelayMs ?? 5 * 60_000, options.peak ?? isPeak, options.offPeak ?? nextOffPeak);
    catchUp = setTimeout(() => { void fire("catch-up"); }, Math.max(1_000, wait));
    catchUp.unref?.();
  }
  // 修复会话在夜检之外结束（部署要排队，可能几小时后）：定期对账，结果状态才不会停在「修复中」
  reconcile = setInterval(() => {
    void (async () => { if (await options.isServing()) await options.service.reconcile(); })().catch((e) => options.log?.(`自愈对账失败：${(e as Error).message}`));
  }, options.reconcileEveryMs ?? 5 * 60_000);
  reconcile.unref?.();
  // 指标自愈巡检：每 5 分钟检查 CI 部署 / 连接线路 / 外部写入指标（命中异常且未在冷却中则立即发起指标检测）
  metricPoll = setInterval(() => {
    void (async () => { if (await options.isServing()) await options.service.runMetricCheck({ reason: "periodic" }); })().catch((e) => options.log?.(`指标自愈巡检失败：${(e as Error).message}`));
  }, options.metricPollEveryMs ?? 5 * 60_000);
  metricPoll.unref?.();
  // 第 1 层主机进程与硬盘容量守护：每 5 分钟巡检一次（仅在线槽位执行）
  const runHostGuard = () => {
    if (stopped) return;
    void (async () => { if (await options.isServing()) await options.service.runHostGuardCheck("periodic"); })().catch((e) => options.log?.(`主机与硬盘守护巡检失败：${(e as Error).message}`));
  };
  hostGuardPoll = setInterval(runHostGuard, options.hostGuardPollEveryMs ?? HOST_GUARD_THRESHOLDS.pollIntervalMs);
  hostGuardPoll.unref?.();
  const initialHostDelay = options.hostGuardInitialDelayMs ?? 15_000;
  if (initialHostDelay > 0) {
    hostGuardInit = setTimeout(runHostGuard, initialHostDelay);
    hostGuardInit.unref?.();
  }
  schedule();
  return () => { stopped = true; clearTimeout(timer); clearTimeout(catchUp); clearTimeout(retry); clearTimeout(serving); clearTimeout(hostGuardInit); clearInterval(reconcile); clearInterval(metricPoll); clearInterval(hostGuardPoll); };
}
