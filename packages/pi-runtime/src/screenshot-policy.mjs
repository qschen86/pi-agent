/** Shared pre-execution policy. Heuristic prevention, not an adversarial code sandbox. */
import {readFileSync, statSync} from 'node:fs';
import {resolve,relative,isAbsolute} from 'node:path';
// 英文会话用的同一条规则（多语言 v4.36，见 runtime-sessions/src/platform-prompts-en.ts）；改中文版时同步改这里。
export const SCREENSHOT_INSTRUCTIONS_EN = `Platform browser acceptance: you must use the platform_browser tool (see its description); do not write or run ad-hoc Playwright/Puppeteer/capture scripts or work around it with shell/code (the project's existing regression tests are the exception); if the tool is unavailable, say so truthfully. Opening console.example.com signs in for acceptance automatically, so never ask for a password; if it stops at the sign-in page, report that truthfully. Captured images in your report must cite the original path and receiptId (the platform verifies the hash).`;
export const SCREENSHOT_INSTRUCTIONS = `平台浏览器验收：必须用 platform_browser 工具（用法见工具描述），禁止临时写/跑 Playwright/Puppeteer/截图脚本或用 shell/代码绕过（项目既有回归测试除外）；工具不可用时如实报告。打开 console.example.com 已自动带验收登录，勿要密码，停在登录页如实报告。汇报截图须引用原始路径与 receiptId（平台校验哈希）。`;
const capture = /(?:\.screenshot\s*\(|\[\s*["']screenshot["']\s*\]\s*\(|\bsave_screenshot\s*\(|\bget_screenshot_as_\w+|\bPage\.captureScreenshot\b|\bcapture_screenshot\s*\(|\b(?:playwright|puppeteer)\b[^\n]*\bscreenshot\b|\bscreencapture\b|--screenshot(?:=|\s))/i;
const runner = /\b(?:node|tsx|ts-node|python[\d.]*|bash|sh|zsh|deno|bun)\b([^\n;&|]*)/g;
const regression = /(?:^|\/)(?:test|tests|__tests__|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
// 平台自有的、会在回合结束由平台自己运行的截图脚本（docs/requirements/v4.26-design-auto-polish，用户 2026-12-05 确认放行）。
// 只认相对工作区根的精确路径；新增条目要同步进 scripts/design-changelog.mjs 的监控范围，让改动留痕。
export const PLATFORM_CAPTURE_ALLOW = ['scripts/design-polish.mjs', 'scripts/ui-evidence.mjs'];
const regressionCommand = /^\s*(?:(?:npm|pnpm|yarn)\s+(?:run\s+)?test(?::[\w-]+)?|(?:npx\s+)?(?:vitest|playwright\s+test))\b[^;&|`\n]*$/;
export function screenshotViolation(name, input, cwd=process.cwd()) {
  if (/^(?:platform_browser|mcp__platform_browser__browser|platform_browser\.browser)$/.test(name)) return;
  if (/screenshot|capture_screen/i.test(name)) return 'SCREENSHOT_TOOL_REQUIRED：请使用 platform_browser 工具截图。';
  if (!/bash|shell|exec|python|node|write|edit|patch|replace|code|命令|文件修改/i.test(name)) return;
  const value = typeof input === 'string' ? input : JSON.stringify(input ?? {});
  const command = typeof input?.command === 'string' ? input.command : typeof input?.cmd === 'string' ? input.cmd : typeof input === 'string' ? input : '';
  // Only execution of the normal test runner is exempt, never arbitrary content with a test filename.
  if (command && regressionCommand.test(command)) return;
  const allowedPath=(path)=>{const rel=relative(resolve(cwd),resolve(cwd,path));return !rel.startsWith('..')&&!isAbsolute(rel)&&PLATFORM_CAPTURE_ALLOW.includes(rel.split('\\').join('/'));};
  const writePath = input?.path ?? input?.file_path;
  if (/^(?:write|edit|Write|Edit|MultiEdit)$/.test(name) && typeof writePath==='string' && allowedPath(writePath)) return;
  let blocked = capture.test(value) || /\b(?:node|tsx|python[\d.]*|bash|sh)\b[^\n;&|]*\b[^\s]*?(?:shots|screenshots|screen-capture)[^\s]*\.(?:m?[jt]s|py|sh)\b/i.test(command);
  for (const match of command.matchAll(runner)) {
    const files=match[1].matchAll(/"([^"\n]+\.(?:[cm]?[jt]s|py|sh))"|'([^'\n]+\.(?:[cm]?[jt]s|py|sh))'|([^\s"'=]+\.(?:[cm]?[jt]s|py|sh))\b/g);
    for(const file of files){const path=resolve(cwd,file[1]??file[2]??file[3]);
      if(allowedPath(path))continue;
      try { if (statSync(path).size<=2*1024*1024 && capture.test(readFileSync(path,'utf8'))) blocked=true; } catch { /* missing executable is handled by the runner */ }
    }
  }
  const isTest=(path)=>{const rel=relative(resolve(cwd),resolve(cwd,path));return !rel.startsWith('..')&&!isAbsolute(rel)&&regression.test(rel);};
  // Codex edits through apply_patch rather than Write/Edit. Only patches wholly inside tests qualify.
  const patch=typeof input==='string'?input:input?.command??input?.patch??input?.input??'';
  const targets=typeof patch==='string'?[...patch.matchAll(/\*\*\* (?:(?:Update|Add|Delete) File|Move to):\s*([^\n\r]+)/g)].map(m=>m[1].trim()):[];
  if(/patch/i.test(name)&&targets.length&&targets.every(t=>isTest(t)||allowedPath(t)))return;
  // Editing regression code is permitted only through a direct file edit, with an explicit test target.
  const path = input?.path ?? input?.file_path;
  if (/^(?:write|edit|Write|Edit|MultiEdit)$/.test(name) && typeof path==='string' && isTest(path)) return;
  return blocked ? 'SCREENSHOT_TOOL_REQUIRED：请调用 platform_browser 工具进行截图验收，不得编写或执行临时截图脚本。已有回归测试请使用项目测试命令。' : undefined;
}
