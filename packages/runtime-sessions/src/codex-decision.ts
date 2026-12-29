import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { decisionMonth, pruneDecisionReceipts } from "./codex-decision-usage.js";
import { availableCodexSuggestion, codexDecisionExclusion, codexPlanningText, simpleCodexEdit, suggestCodex, type CodexDecisionInfo, type CodexSelection, type CodexSuggestion } from "./codex-selection.js";
import type { CodexSpeed, ModelOption } from "./types.js";

type Stage = CodexSelection["stage"];
type Request = {
  stage: Stage;
  key: string;
  text: string;
  models: ModelOption[];
  allowed?: string[];
  speed?: CodexSpeed;
  hasImages?: boolean;
};
export type CodexDecisionResult = { recommendation?: CodexSuggestion; decision?: CodexDecisionInfo };
export type CodexDecisionProvider = ((stage: Stage, text: string) => Promise<CodexDecisionResult>) & {
  configured?: () => boolean;
};

const endpoint = "https://generativelanguage.googleapis.com/v1beta/decisions";
const provider = "gemini-decision-2" as const;
const options = {
  transform: { model: "gpt-6.1-sol", effort: "low", reason: "text" },
  bounded: { model: "gpt-6.1-sol", effort: "medium", reason: "question" },
  integrated: { model: "gpt-6.3-astra", effort: "medium", reason: "integration" },
  complex: { model: "gpt-6.3-astra", effort: "high", reason: "complex" },
};
const criteria = {
  transform: "Only rephrase, translate, shorten or format supplied text. No design, reasoning or implementation.",
  bounded: "Focused question, explanation, UI placement or small local change with no cross-component dependencies.",
  integrated: "Implement a feature, debug a defect, modify multiple files, connect frontend and backend, persist data or verify integration.",
  complex: "Design architecture, maintain concurrency or consistency across systems, migrate data, handle rollback or solve a difficult root cause.",
  unclear: "Too little or conflicting evidence to determine the work.",
};

// Only these constant descriptors may cross the provider boundary. Never copy matches, identifiers,
// conversation turns, labels from model catalogues or model names into the request.
const signals: [RegExp, string][] = [
  [/翻译|译为|translate/i, "translation"],
  [/改写|润色|措辞|rewrite|rephrase/i, "rewriting"],
  [/整理|总结|转成表格|概括|压缩|摘要|summari[sz]e|format/i, "summarization or formatting"],
  [/怎么|如何|什么|哪里|在哪|放哪|是否|哪种|合适|解释|说明|比较|区别|[?？]|explain|compare|how to/i, "answer a question or explain options"],
  [/文案|标题|提示语|错别字|typo|button label/i, "interface wording"],
  [/高保真|high[- ]fidelity/i, "high-fidelity prototype"],
  [/字号|间距|颜色|布局|对齐|圆角|边距|留白|排版|spacing|layout/i, "visual layout"],
  [/页面|设置|开关|按钮|入口|交互|弹窗|弹层|对话框|原型|设计稿|菜单|界面|表单|ui\b|screen|toggle/i, "user interface"],
  [/放哪|在哪|哪里|位置|摆放|placement/i, "placement"],
  [/新增|增加|实现|开发|落地|添加|改造|implement|build a|add a/i, "new behavior requested"],
  [/只改|仅改|单处|只需要|仅调整|only change/i, "limited local edit"],
  [/多文件|多组件|多个文件|multiple files/i, "changes span several files"],
  [/前后端|前端|frontend|front-end/i, "frontend"],
  [/前后端|后端|backend|back-end/i, "backend"],
  [/接口|\bapi\b|协议/i, "API"],
  [/数据库|存储|持久化|落盘|database|persist/i, "persistent storage"],
  [/联动|对接|集成|接入|integrat/i, "integration"],
  [/回归|测试|验收|验证|test|verification/i, "testing and verification"],
  [/修复|调试|崩溃|报错|卡死|排查|bug|debug|fix/i, "diagnose or fix a defect"],
  [/根因|疑难|死锁|内存泄漏|root cause|deadlock/i, "root cause investigation"],
  [/架构|重构|分布式|architecture|refactor/i, "system architecture"],
  [/跨.{0,6}(模块|平台|服务|系统|端|运行时)|cross[- ](service|module|system)/i, "cross-system coordination"],
  [/迁移|migration/i, "migration"],
  [/并发|竞态|concurren|race condition/i, "concurrency"],
  [/回滚|rollback/i, "rollback"],
  [/一致性|consistency/i, "consistency constraints"],
  [/鉴权|权限边界|authorization/i, "authorization boundaries"],
  [/业务逻辑|业务规则/, "business logic"],
  [/数据安全|权限/, "security constraints"],
  [/性能|吞吐|延迟|performance|latency/i, "performance constraints"],
];

function decisionInput(stage: Stage, text: string): string {
  const clauses = text.split(/[，。；,;\n]/).filter(c => !/^\s*(?:不需要|不要|不涉及|不用|不做|无需|do not|without\b)/i.test(c));
  const facts = signals.filter(([pattern]) => clauses.some(c => pattern.test(c))).map(([, label]) => label);
  const edit = simpleCodexEdit(stage, text);
  if (edit === "wording" && !facts.includes("interface wording")) facts.push("interface wording");
  if (edit && !facts.includes("limited local edit")) facts.push("limited local edit");
  const task = stage === "chat" ? "Planning: answer the initial request." : "Implementation: carry out the confirmed scope.";
  return task + " Task evidence: " + (facts.join(", ") || "unspecified") + ".";
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const probability = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

function parseDecision(stage: Stage, body: unknown): CodexDecisionResult {
  const decision: CodexDecisionInfo = { provider, status: "invalid" };
  if (!isRecord(body) || body.error) return { decision };
  if (isRecord(body.usage) && typeof body.usage.total_input_tokens === "number" &&
      Number.isSafeInteger(body.usage.total_input_tokens) && body.usage.total_input_tokens >= 0)
    decision.inputTokens = body.usage.total_input_tokens;
  if (isRecord(body.prompt_feedback) && body.prompt_feedback.block_reason) return { decision: { ...decision, status: "blocked" } };
  const answers = body.answers;
  if (!isRecord(answers) || Object.keys(answers).length !== 1 || !isRecord(answers.route)) return { decision };
  const { type, choice, confidence, probabilities } = answers.route;
  const names = Object.keys(criteria);
  if (type !== "choice" || typeof choice !== "string" || !names.includes(choice) || !probability(confidence) ||
      !isRecord(probabilities) || Object.keys(probabilities).length !== names.length ||
      names.some(k => !probability(probabilities[k]))) return { decision };
  const values = Object.values(probabilities) as number[];
  if (Math.abs(values.reduce((a,b) => a + b, 0) - 1) > 0.01 || probabilities[choice] !== Math.max(...values) ||
      Math.abs(confidence - Math.max(...values)) > 0.001) return { decision };
  decision.confidence = confidence;
  if (choice === "unclear" || confidence < 0.60 || (stage === "upgrade" && choice === "transform"))
    return { decision: { ...decision, status: "abstained" } };
  const recommendation = { ...options[choice as keyof typeof options] };
  if (stage === "upgrade" && choice === "bounded") recommendation.reason = "local";
  return { decision: { ...decision, status: "selected" }, recommendation };
}

export function googleCodexDecision(key: () => string | undefined, request: typeof fetch = fetch): CodexDecisionProvider {
  const decide: CodexDecisionProvider = async (stage, text) => {
    const apiKey = key();
    if (!apiKey) return { decision: { provider: "none", status: "missing-key" } };
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const body = JSON.stringify({
      model: provider, input: decisionInput(stage, text),
      questions: { route: { type: "choice", criteria, instructions: stage === "chat"
        ? "Select the work needed NOW. A question about placement or wording is bounded even if the user mentions adding a feature. Do not assume later implementation."
        : "Classify confirmed implementation including all dependencies. Prioritize concurrency, rollback and architecture over routine integration. Ignore planning questions." } }
    });
    const signal = AbortSignal.timeout(6000);
    try {
      const res = await request(endpoint, { method: "POST", redirect: "error", signal,
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey }, body });
      if (!res.ok) {
        await res.body?.cancel();
        return { decision: { provider, http: res.status, elapsedMs: elapsed(), status: res.status === 429 ? "rate-limited" : "transport" } };
      }
      const result = parseDecision(stage, await res.json().catch(error => {
        if (error instanceof SyntaxError) return null;
        throw error;
      }));
      return { ...result, decision: { ...result.decision!, http: res.status, elapsedMs: elapsed() } };
    } catch {
      return { decision: { provider, status: signal.aborted ? "timeout" : "transport", elapsedMs: elapsed() } };
    }
  };
  decide.configured = () => !!key();
  return decide;
}

// A reservation precedes the only outbound request. A lost response (including a service restart)
// must never trigger a second billable call. Only the request digest and bounded result are retained.
export class CodexDecisions {
  private readonly pending = new Map<string, Promise<CodexDecisionResult>>();
  private database?: import("node:sqlite").DatabaseSync;
  private closed = false;

  constructor(private readonly dir: string, private readonly evaluate?: CodexDecisionProvider) {}

  // Reading settings must not reserve a request, create a database or prune receipts.
  usage() {
    let configured = false;
    let reader: import("node:sqlite").DatabaseSync | undefined;
    try {
      configured = this.evaluate?.configured?.() ?? !!this.evaluate;
      const file = join(this.dir, "codex-decisions.sqlite");
      if (!this.database && statSync(file, { throwIfNoEntry: false })) {
        const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
        reader = new DatabaseSync(file, { readOnly: true });
      }
      return { configured, month: decisionMonth(this.database ?? reader, Date.now()) };
    } catch {
      return { configured, month: null };
    } finally {
      reader?.close();
    }
  }

  private receipts() {
    if (this.closed) throw Error("closed");
    if (!this.database) {
      const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
      const db = new DatabaseSync(join(this.dir, "codex-decisions.sqlite"));
      try {
        db.exec("CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, created INTEGER NOT NULL, result TEXT)");
        pruneDecisionReceipts(db, Date.now());
      } catch (error) {
        db.close();
        throw error;
      }
      this.database = db;
    }
    return this.database;
  }

  close() {
    this.closed = true;
    this.database?.close();
    this.database = undefined;
  }

  async select(req: Request, readOnly = false): Promise<CodexDecisionResult> {
    // Preview receives the typed draft; creation can also contain the frozen page snapshot.
    // Normalize before eligibility, the receipt digest, provider selection and offline fallback.
    if (req.stage === "chat") req = { ...req, text: codexPlanningText(req.text) };
    const { stage, key, text, models, allowed, speed } = req;
    const exclusion = codexDecisionExclusion(text, speed, req.hasImages);
    if (exclusion) return stage === "upgrade" ? { decision: { provider: "none", status: exclusion } } : {};
    if (!this.evaluate) {
      if (readOnly) return {};
      const recommendation = suggestCodex(stage, text, models, allowed, speed, req.hasImages);
      if (!recommendation && stage === "upgrade") return { decision: { provider: "none", status: "no-match" } };
      return { recommendation };
    }
    const resolve = (pair: CodexSuggestion) => availableCodexSuggestion(pair, models, allowed);
    if (!Object.values(options).some(resolve))
      return stage === "upgrade" ? { decision: { provider: "none", status: "unavailable" } } : {};
    const id = createHash("sha256").update(JSON.stringify([stage, key, text.trim()])).digest("hex");
    let result: CodexDecisionResult;
    try {
      const active = this.pending.get(id);
      if (active) result = await active;
      else {
        const db = this.receipts();
        const claimed = !readOnly && db.prepare("INSERT OR IGNORE INTO decisions(id,created) VALUES(?,?)").run(id, Date.now()).changes;
        if (claimed) {
          const run = this.run(req, id);
          this.pending.set(id, run);
          try { result = await run; }
          finally { this.pending.delete(id); }
        } else {
          const row = db.prepare("SELECT result FROM decisions WHERE id=?").get(id);
          if (!row) return {};
          result = typeof row.result === "string" ? JSON.parse(row.result) as CodexDecisionResult :
            { decision: { provider: "none", status: "interrupted" } };
        }
      }
    } catch {
      return { decision: { provider: "none", status: "storage" } };
    }
    // Resolve even an older receipt against the current profile without reissuing the decision.
    if (!result.recommendation) return result;
    const recommendation = resolve(result.recommendation);
    return recommendation ? { ...result, recommendation } : { decision: { provider: "none", status: "unavailable" } };
  }

  private async run(req: Request, id: string): Promise<CodexDecisionResult> {
    let result: CodexDecisionResult;
    try { result = await this.evaluate!(req.stage, req.text); }
    catch { result = { decision: { provider: "none", status: "transport" } }; }
    // Only a complete, bounded edit can recover an abstention. Never override a
    // provider choice or run the broader offline rules for blocked/invalid replies.
    if (!result.recommendation && result.decision &&
        ["missing-key", "timeout", "transport", "rate-limited", "abstained"].includes(result.decision.status)) {
      const mode = result.decision.status === "abstained" ? "abstained" : "offline";
      const fallback = suggestCodex(req.stage, req.text, req.models, req.allowed, req.speed, req.hasImages, mode);
      if (fallback) result = { recommendation: fallback, decision: { ...result.decision, provider: "local" } };
    }
    this.receipts().prepare("UPDATE decisions SET result=? WHERE id=?").run(JSON.stringify(result), id);
    return result;
  }
}
