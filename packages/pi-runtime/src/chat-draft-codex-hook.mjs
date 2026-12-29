/**
 * Codex 问答阶段出稿的 PreToolUse 钩子：`node chat-draft-codex-hook.mjs <草稿目录>`。
 * Codex 每次调用工具前把 {tool_name, tool_input, cwd} 从标准输入送进来；这里套 Pi / Claude 共用的草稿区规则
 * （chat-draft-policy.mjs 的 codexDraftHookViolation），不合规就拒绝。
 * Codex 的权限档案在系统层只放行草稿目录可写，这道钩子管的是「跑什么命令」：预览要放开本机网络，
 * 单靠文件限制拦不住经本机接口做的事。输入读不懂一律拒绝（退出码 2）。
 */
import { codexDraftHookViolation } from './chat-draft-policy.mjs';

const [draftDir, ...memoryDirs] = process.argv.slice(2);
let input = '';
for await (const chunk of process.stdin) { input += chunk; if (input.length > 4 * 1024 * 1024) { process.stderr.write('Chat draft hook input too large'); process.exit(2); } }
try {
  if (!draftDir || !draftDir.startsWith('/')) throw new Error('missing draft dir');
  if (memoryDirs.some((d) => !d || !d.startsWith('/'))) throw new Error('invalid memory dir');
  const reason = codexDraftHookViolation(JSON.parse(input), draftDir, memoryDirs);
  if (reason) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  else process.stdout.write('{}');
} catch { process.stderr.write('Chat draft hook invalid input'); process.exitCode = 2; }
