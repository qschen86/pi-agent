import type { EnforcementRule, RuleVerdict, TurnEvidence } from "../memory-enforcement.js";
import type { UserConfirmationFact } from "../memory-probes.js";

export interface DeployCheckContextFact {
  source?: "cli" | "web-manual" | "auto-retry" | "other";
  action?: string;
  sessionId?: string | null;
  sha?: string;
  ref?: string;
}

function deployCtxOf(ev: TurnEvidence): DeployCheckContextFact | null {
  const raw = ev.facts?.["deploy-check-context"];
  if (!raw || typeof raw !== "object") return null;
  return raw as DeployCheckContextFact;
}

function userConfirmOf(ev: TurnEvidence): UserConfirmationFact | null {
  const raw = ev.facts?.["user-confirmation"];
  if (!raw || typeof raw !== "object") return null;
  const f = raw as Partial<UserConfirmationFact>;
  return {
    recentUserMessages: Array.isArray(f.recentUserMessages) ? f.recentUserMessages : [],
    hasExplicitDeployConfirm: f.hasExplicitDeployConfirm === true,
    matchedQuote: typeof f.matchedQuote === "string" ? f.matchedQuote : null,
    matchedTurnNo: typeof f.matchedTurnNo === "number" ? f.matchedTurnNo : null,
    isAutoRetry: f.isAutoRetry === true
  };
}

export const rule: EnforcementRule = {
  id: "deploy-user-confirmation",
  title: "部署登记核对：用户确认后才能登记部署",
  description:
    "适合记录「改动前先确认需求和方案；用户确认后再提交或部署」这类事前部署确认要求。挂在 deploy-request（部署登记）节点，检查受管会话通过命令行登记部署前，最近的人类原话里是否有明确部署确认；Web 界面人工点击部署、平台自动重试与回滚不适用。",
  node: "deploy-request",
  probes: ["user-confirmation"],
  scope:
    [
      "什么时候查：受管会话通过命令行（scripts/deploy-gui.sh --when-idle）发起部署登记时检查",
      "不算违规（直接放行）：",
      "· 用户在 Web 页面手动点击「部署」按钮（点击动作本身即为确认）",
      "· 平台自动重新登记（冲突自动解决、门禁失败自动修复、预跑修复重登、额度恢复续聊）",
      "· 回滚操作（action=rollback）或非受管独立终端手工部署",
      "· 取不到会话最近人类消息时放行，避免误拦紧急部署"
    ].join("\n"),
  criteria:
    [
      "通过：",
      "· facts.user-confirmation.hasExplicitDeployConfirm 为 true（最近 3 条真实人类消息 origin.kind==='user' 中出现明确部署确认，且非否定/条件语境）",
      "· 平台自动通知、助手回复中的承诺不计为用户确认"
    ].join("\n"),
  feedback:
    [
      "1. 停止自动登记部署，先向用户简明汇报本次改动与验证结果",
      "2. 请用户明确回复确认部署，或由用户在页面直接点击「部署」按钮",
      "3. 收到用户明确确认后再运行 scripts/deploy-gui.sh --when-idle"
    ].join("\n"),
  fits: (statement) =>
    /确认后.{0,8}(?:再|才).{0,6}(?:提交|部署)|部署前.{0,10}确认|未确认.{0,6}(?:不得|不要|不许).{0,4}部署/.test(statement),
  applies(ev) {
    const ctx = deployCtxOf(ev);
    if (ctx) {
      if (ctx.source === "web-manual" || ctx.source === "auto-retry") return false;
      if (ctx.action === "rollback") return false;
      if (!ctx.sessionId) return false;
    }
    const uc = userConfirmOf(ev);
    if (uc?.isAutoRetry) return false;
    return true;
  },
  check(ev): RuleVerdict {
    const uc = userConfirmOf(ev);
    if (!uc) return { pass: true };
    if (uc.hasExplicitDeployConfirm) return { pass: true };
    return {
      pass: false,
      problem: "本会话最近的人类消息里未检测到明确的部署确认，当前命令行部署登记尚未获得用户许可。",
      fix: [
        "1. 先向用户汇报当前改动内容与测试验证结果，请用户明确回复确认部署；",
        "2. 收到用户明确确认后再重新运行 scripts/deploy-gui.sh --when-idle，或由用户在页面直接点击「部署」。"
      ].join("\n")
    };
  }
};
