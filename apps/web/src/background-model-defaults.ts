import type { RoleModelConfig } from "@pi-agent/model-port";
import { PHASE_PLAN_CONFIG, QUICK_REPLY_CONFIG, TURN_DIGEST_CONFIG } from "@pi-agent/runtime-sessions";
import { SESSION_TITLE_CONFIG } from "../../../packages/runtime-sessions/src/session-title.js";
import type { Scene } from "./background-model-policy.js";
import { NOTE_KIND_CONFIG } from "./note-kind.js";
import { NOTE_CATEGORY_CONFIG, NOTE_EVENT_CONFIG, NOTE_TOPIC_CONFIG } from "./note-categories.js";
import { NOTE_DEVELOPMENT_CONFIG, NOTE_ITERATION_CONFIG, NOTE_ITERATION_REVIEW_CONFIG, NOTE_RANKING_CONFIG } from "./note-iterations.js";
import { DISTILL_CONFIG } from "./memory/public/pipeline/distill.js";
import { SCOPE_JUDGE_CONFIG } from "./memory/public/pipeline/scope-judge.js";
import { ATTACH_CONFIG, STATEMENT_CONFIG } from "./memory/public/pipeline/topics.js";
import { REVIEW_CONFIG } from "./memory/public/pipeline/topic-review.js";
import { AUDIT_CONFIG } from "./memory/public/pipeline/handoff.js";
import { CONSTRAINT_CONFIG } from "./memory/public/pipeline/constraint.js";
import { RULE_DRAFT_CONFIG, RULE_TRIGGER_CONFIG } from "./memory/public/pipeline/rule-draft.js";
import { RULE_JUDGE_CONFIG } from "./memory/public/pipeline/rule-judge.js";
import { SAMPLING_CONFIG } from "./memory/harness/sampling.js";
import { ALIGN_CONFIG, MISSING_CONFIG } from "./memory/alignment/judge.js";
import { TRIAGE_CONFIG } from "./diagnostics/triage.js";
import { MERGE_CONFIG } from "./error-stats/merge.js";
import { ASSESS_CONFIG } from "./error-stats/assess.js";
import { PROMOTE_CONFIG } from "./error-stats/promote.js";
import { ESCAPE_CONFIG } from "./harness-scorecard/escapes.js";
import { DESIGN_REVIEW_CONFIG } from "./design-visual-review.js";
import { PREVIEW_REVIEW_RUNTIMES } from "./design-preview-review.js";
import { RISK_BACKUP_RUNTIMES } from "./self-heal/risk-reviewers.js";
import { ANALYSIS_CONFIG } from "./runtime-updates/analysis.js";
import { ARTIFACT_TAG_CONFIG } from "./artifact-tagging.js";
import { CHALLENGE_POEM_CONFIG } from "./challenge-poem.js";
import { CHALLENGE_ICON_CONFIG } from "./challenge-icon.js";
import { GAME_COMPANION_CONFIG, GAME_COMPANION_MEMORY_CONFIG } from "./game-companion.js";
import { WRONG_BOOK_READ_CONFIG, WRONG_BOOK_QUIZ_CONFIG, WRONG_BOOK_VERIFY_CONFIG, WRONG_BOOK_EXPLAIN_CONFIG } from "./wrong-book-ai.js";
import { POLICY_BOOK_READ_CONFIG, POLICY_BOOK_PDF_READ_CONFIG } from "./policy-book-read.js";
import { LEDGER_CHAT_CONFIG } from "./ledger-chat.js";

// 仅用于展示。直接引用调用方的角色配置，按任务才能确定的选择保留其来源。
type Fixed = Pick<RoleModelConfig, "provider" | "model" | "thinking">;
type Source = "board" | "priority" | "executor" | "dual" | "preview" | "visual";
const flash = { provider: "deepseek", model: "deepseek-flash" };
// 公开版用空桩替换未发布应用。仅这些应用的配置可能缺失，其他场景仍需声明真实配置或选择依据。
type OptionalAppScene = "gameCompanion" | "game-companion-memory" | "wrongBookRead" | "wrongBookQuiz"
  | "wrongBookVerify" | "wrongBookExplain" | "policyBookRead" | "policy-book-read-pdf" | "ledgerChat";
const defaults: { [K in Scene]: K extends OptionalAppScene ? Fixed | undefined : Fixed | Source } = {
  sessionTitle: SESSION_TITLE_CONFIG, quickReply: QUICK_REPLY_CONFIG, turnDigest: TURN_DIGEST_CONFIG,
  phasePlan: PHASE_PLAN_CONFIG, phaseProgress: PHASE_PLAN_CONFIG,
  noteKind: NOTE_KIND_CONFIG, "note-topic": NOTE_TOPIC_CONFIG, "note-category": NOTE_CATEGORY_CONFIG,
  "note-event": NOTE_EVENT_CONFIG, noteDevelopment: NOTE_DEVELOPMENT_CONFIG, noteIteration: NOTE_ITERATION_CONFIG,
  "note-iteration-review": NOTE_ITERATION_REVIEW_CONFIG, noteRanking: NOTE_RANKING_CONFIG,
  "memory-distill": DISTILL_CONFIG, "memory-scope": SCOPE_JUDGE_CONFIG, "memory-attach": ATTACH_CONFIG,
  "memory-statement": STATEMENT_CONFIG, "memory-topic-review": REVIEW_CONFIG,
  "memory-manual-group": { ...flash, thinking: "high" }, "memory-manual-shorten": { ...flash, thinking: "off" },
  "memory-ownership-audit": AUDIT_CONFIG, "memory-constraint": CONSTRAINT_CONFIG,
  "memory-rule-draft": RULE_DRAFT_CONFIG, "memory-rule-trigger": RULE_TRIGGER_CONFIG,
  "memory-rule-judge": RULE_JUDGE_CONFIG, "memory-soft-sample": SAMPLING_CONFIG,
  "memory-align": ALIGN_CONFIG, "memory-align-missing": MISSING_CONFIG, correctMemory: "executor", verifyFacts: "priority",
  diagnosticTriage: TRIAGE_CONFIG, errorStatsMerge: MERGE_CONFIG, errorStatsAssess: ASSESS_CONFIG,
  "error-stats-promote": PROMOTE_CONFIG, harnessEscape: ESCAPE_CONFIG,
  selfHealBenefit: "board", selfHealClassify: "board", selfHealTopic: "board", selfHealRevise: "board",
  selfHealUi: "board", selfHealReport: { ...flash, thinking: "low" },
  risk: "dual", "ui-flow": "dual", diff: "dual", fix: "priority", "ui-preview": "priority",
  "ui-acceptance": "priority", relay: "priority", revert: "priority",
  visualReviewer: "visual", manualVisual: { ...DESIGN_REVIEW_CONFIG, thinking: "high" }, "ui-preview-review": "preview",
  runtimeUpdateAnalysis: ANALYSIS_CONFIG, "open-source-release-v1": flash, "open-source-privacy-audit-v1": flash,
  "heji-site-sync-v1": flash, siteSync: "priority", upgrade: "executor",
  artifactCategory: ARTIFACT_TAG_CONFIG, challengePoem: CHALLENGE_POEM_CONFIG, challengeIcon: CHALLENGE_ICON_CONFIG,
  gameCompanion: GAME_COMPANION_CONFIG, "game-companion-memory": GAME_COMPANION_MEMORY_CONFIG,
  wrongBookRead: WRONG_BOOK_READ_CONFIG, wrongBookQuiz: WRONG_BOOK_QUIZ_CONFIG, wrongBookVerify: WRONG_BOOK_VERIFY_CONFIG,
  wrongBookExplain: WRONG_BOOK_EXPLAIN_CONFIG, policyBookRead: POLICY_BOOK_READ_CONFIG,
  "policy-book-read-pdf": POLICY_BOOK_PDF_READ_CONFIG, ledgerChat: LEDGER_CHAT_CONFIG
};

export function defaultConfig(id: Scene) {
  const config = defaults[id];
  if (config === undefined) return undefined;
  if (typeof config !== "string") {
    return { runtime: "pi", model: config.provider + "/" + config.model, effort: config.thinking };
  }
  switch (config) {
    case "dual": return { source: config, backups: [...RISK_BACKUP_RUNTIMES] };
    case "preview": return { source: config, backups: [...PREVIEW_REVIEW_RUNTIMES] };
    case "visual": return { source: config, runtime: "pi", model: DESIGN_REVIEW_CONFIG.provider + "/" + DESIGN_REVIEW_CONFIG.model };
    case "board": return { source: config, runtime: "pi" };
    default: return { source: config };
  }
}
