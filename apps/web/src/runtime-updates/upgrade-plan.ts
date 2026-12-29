/** 升级由 Codex 执行，避免运行时在自身进程里替换二进制。 */
import type { AnalysisRecord } from "./store.js";
import type { UpdateKind } from "./sources.js";

export type UpgradeExecutor = "pi" | "codex";
/** 升级谁 → 由谁来执行 */
export const UPGRADE_EXECUTOR: Partial<Record<UpdateKind, UpgradeExecutor>> = { pi: "codex", antigravity: "codex", qodercn: "codex" };

export interface UpgradePlan {
  target: UpdateKind; from: string; to: string;
  executor: UpgradeExecutor; workspace: string; title: string; prompt: string;
  /** 升级要写全局安装目录，需要不受工作区限制。 */
  permissionMode: string; worktree: boolean;
}


function context(analysis: AnalysisRecord | null, breaking: string[]): string {
  const lines: string[] = [];
  if (breaking.length) lines.push("【更新日志里的破坏性变更，需要逐条核对平台是否受影响】", ...breaking.map((b) => `- ${b}`));
  const v = analysis?.value;
  if (v) {
    lines.push("", `【平台上次的 AI 分析：${{ upgrade: "建议升级", wait: "建议观望", skip: "暂不升级" }[v.verdict]}】${v.reason}`);
    if (v.risks.length) lines.push("风险：", ...v.risks.map((r) => `- ${r.title}：${r.detail}`));
    if (v.compat.length) lines.push("要兼容的：", ...v.compat.map((c) => `- ${c.what}：${c.action}`));
    if (v.testPlan.length) lines.push("建议的验证：", ...v.testPlan.map((t) => `- ${t}`));
  }
  return lines.join("\n");
}

export function buildUpgradePlan(input: {
  target: "pi" | "claude-code" | "antigravity" | "qodercn"; from: string; to: string; workspace: string; analysis: AnalysisRecord | null; breaking: string[];
}): UpgradePlan {
  const { target, from, to } = input;
  if (target === "claude-code") throw new Error("Claude Code runtime 已下线");
  const extra = context(input.analysis, input.breaking);
  const subject = target === "pi" ? "Pi CLI（@earendil-works/pi-coding-agent）" : target === "antigravity" ? "Antigravity CLI（agy）" : "QoderCN CLI（qodercn）";
  const header = `你是执行者：把 pi-agent 平台依赖的 ${subject} 从 ${from} 升级到 ${to}。用户已在「设置 → 运行时更新」点了升级，这就是授权，不用再逐步确认。你运行在Codex上，不是被升级的对象，所以可以直接操作它。`;
  if (target === "qodercn") {
    const prompt = [
      header, "",
      "qodercn 是独立 CLI（位于 ~/.qoder-cn/entry/qodercn 与 ~/.qoder-cn/bin/qoderclicn），不走 npm，升级后不用改代码也不用部署。任何一步失败就回滚，不要留下半成品。步骤：",
      `1. 记下现状：which qodercn、qodercn --version（应为 ${from}）与 qodercn status -o json`,
      `2. 升级：qodercn update；再 qodercn --version 核对是否为 ${to}。若版本不符或升级失败，执行 qodercn rollback 回滚并汇报`,
      "3. 验证：qodercn status -o json 应返回 logged_in=true；再跑 npx vitest run packages/runtime-sessions/test/qodercn.test.ts（工作目录是 pi-agent 仓库）",
      "4. 核对 ACP 面：qodercn --acp 握手、session/new 返回会话 ID 与模型列表、session/resume 可用（见第 6 步探针）",
      `5. 任何一步失败：执行 qodercn rollback 并用 qodercn --version 核对回到 ${from}，把失败命令与输出原样汇报`,
      "6. 全部通过后尝试 curl -s -X POST http://127.0.0.1:8780/api/runtime-profiles/qodercn/probe 刷新平台的 QoderCN 检查；调不通就在汇报里提醒用户到「设置 → 运行时配置」点「检查」",
      "",
      "不要改仓库代码、不要提交、不要部署；已在运行的 qodercn 进程空闲 10 分钟会自行退出。结束时用几行汇报：版本变化、验证结果、是否需要用户后续动作。",
      extra ? `\n${extra}` : ""
    ].join("\n").trimEnd();
    return { target, from, to, executor: "codex", workspace: input.workspace, title: `升级 QoderCN ${from} → ${to}`, prompt, permissionMode: "full-access", worktree: false };
  }
  if (target === "antigravity") {
    const bak = `/tmp/agy-${from}-backup`;
    const prompt = [
      header, "",
      "agy 是单个二进制（通常在 ~/.local/bin/agy），不走 npm，升级后不用改代码也不用部署。任何一步失败就走回滚，不要留下半成品。步骤：",
      `1. 记下现状：which agy、agy --version（应为 ${from}），把它备份：cp -p "$(which agy)" ${bak}`,
      `2. 升级：agy update；再 agy --version 核对是否为 ${to}。不是（比如发布清单比推送先到）就回滚并汇报，不要反复重试。agy update 不可用时的兜底：mv 现有二进制到备份名，再跑 curl -fsSL https://antigravity.google/cli/install.sh | bash（安装脚本会校验 sha512，已有二进制时它会直接退出，所以要先挪走）`,
      "3. 验证：agy -p /usage --output-format json 应返回 status=SUCCESS、command.name=usage（平台额度解析 parseAntigravityQuota 依赖它）；再跑 npx vitest run packages/runtime-sessions/test/antigravity.test.ts packages/runtime-sessions/test/antigravity-continuation.test.ts apps/web/test/runtime-antigravity-check.test.ts（工作目录是 pi-agent 仓库，缺依赖先 npm ci --ignore-scripts）",
      "4. 平台依赖的 ACP 面也要核对：agy acp 能握手、session/new 返回会话 ID、session/resume 可用（可以直接用平台的探针，见第 6 步）；对照下面的更新日志有没有改 acp、/usage、会话库（steps 指纹）的条目",
      `5. 任何一步失败或版本不对：用 mv 把备份换回去（先 cp ${bak} "$(dirname "$(which agy)")/agy.restore" 再 mv 覆盖；不要原地 cp 覆盖，macOS 上会让二进制签名失效），再 agy --version 确认回到 ${from}，把失败的命令和输出原样汇报`,
      "6. 全部通过后尝试 curl -s -X POST http://127.0.0.1:8780/api/runtime-profiles/antigravity/probe 刷新平台的 Antigravity 检查；调不通就在汇报里提醒用户到「设置 → 运行时配置」点「检查」",
      "",
      "不要改仓库代码、不要提交、不要部署；已经在跑的 agy 进程不用杀，它们空闲 10 分钟会自己退出，下一轮会话才用新版。结束时用几行汇报：版本变化、验证结果、是否需要用户后续动作。",
      extra ? `\n${extra}` : ""
    ].join("\n").trimEnd();
    return { target, from, to, executor: "codex", workspace: input.workspace, title: `升级 Antigravity ${from} → ${to}`, prompt, permissionMode: "full-access", worktree: false };
  }
  if (target === "pi") {
    const pkg = "@earendil-works/pi-coding-agent", tmp = `/tmp/pi-${to}`;
    const prompt = [
      header, "",
      "任何一步失败就停下，不要替换全局版本，把失败的命令和输出原样汇报。步骤：",
      `1. 临时前缀试装：npm i -g --prefix ${tmp} ${pkg}@${to}`,
      `2. 用候选版跑兼容测试（工作目录是 pi-agent 仓库，缺依赖先 npm ci --ignore-scripts）：PI_BIN=${tmp}/bin/pi PATH=${tmp}/bin:$PATH PI_SANDBOX_PARITY=1 npx vitest run packages/runtime-sessions/test/pi-sandbox-parity-live.test.ts tests/replay/pi-replay-capture.test.ts，再用同样的 PI_BIN/PATH 跑全量测试`,
      `3. 确认 ${tmp}/lib/node_modules/${pkg}/dist 下 core/agent-session.js、cli/args.js、modes/rpc/rpc-types.d.ts 还在（PiDriver 探针依赖这三个文件），探针标记没变`,
      `4. 全部通过再替换全局版本：npm i -g ${pkg}@${to}；用 pi --version 核对`,
      `5. 替换后如果 pi 起不来或版本不对，立刻回滚：npm i -g ${pkg}@${from}`,
      "6. 尝试 curl -s -X POST http://127.0.0.1:8780/api/runtime-profiles/pi/probe 刷新平台的 Pi 检查；调不通就在汇报里提醒用户到「设置 → 运行时配置」点「检查」。Pi 评测资格需要重新验收，也提一句",
      "",
      "不要改仓库代码、不要提交、不要部署。结束时用几行汇报：测试结果、最终版本、是否需要用户后续动作。",
      extra ? `\n${extra}` : ""
    ].join("\n").trimEnd();
    return { target, from, to, executor: "codex", workspace: input.workspace, title: `升级 Pi ${from} → ${to}`, prompt, permissionMode: "full-access", worktree: false };
  }
  throw new Error(`不支持的升级目标：${target}`);
}
