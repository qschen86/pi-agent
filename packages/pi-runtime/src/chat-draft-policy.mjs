/**
 * 问答阶段的「草稿区」闸门（v4.37 问答出稿）：问答会话只能往 `<仓库>/.ui-refinement-runs/` 写设计稿，
 * 命令只放行「界面打磨」的出稿脚本和只读命令。Pi 工具闸门、Claude PreToolUse、Codex PreToolUse 钩子
 * （chat-draft-codex-hook.mjs）共用这一份规则。
 *
 * 另外：`memoryDirs`（Claude 本项目的自动记忆目录）里的 `.md` 也能写、改（不能删、不能跑命令）；
 * `timeout` / `gtimeout` 包着的命令按里面那条命令判断。
 *
 * 这是规则拦截，不是沙箱：Pi 另有 Seatbelt、Codex 另有权限档案只放行草稿目录兜底；Claude 只靠这道规则。
 * Codex 的沙箱里起不了无头浏览器、也停不了别的命令起的进程：这两条脚本要到沙箱外跑，
 * 能不能出去由 `chatDraftEscalationAllowed` 判断（只认 capture-page 和 start-target --stop）。
 * 判不清的一律拒绝（变量展开、命令替换、heredoc、嵌套 shell、未知命令）。
 */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { pythonReadOnlyPaths } from './python-readonly-policy.mjs';

export const CHAT_DRAFT_DIRNAME = '.ui-refinement-runs';
/** 可以在问答阶段跑的出稿脚本（skills/platform/ui-design-refinement/scripts/<名>.mjs） */
export const CHAT_DRAFT_SCRIPTS = Object.freeze(['draft', 'preview', 'start-target', 'capture-page', 'style', 'resolve-target']);

export const CHAT_DRAFT_DENIED_HINT = '被拒后不要重试这条操作或换写法绕过：改用允许的工具，或直接向用户说明受阻步骤和原因。改代码、提交或部署前，先在回复末尾问用户「要我开始改吗？」';
const HINT = CHAT_DRAFT_DENIED_HINT;
const deny = (why) => `CHAT_DRAFT_ONLY：问答阶段只能在 ${CHAT_DRAFT_DIRNAME}/ 里出设计稿，${why}。${HINT}`;

const within = (p, root) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
/** 最近的已存在祖先取 realpath（挡住指向外面的符号链接），不存在的尾部按字面接上。 */
function canon(p) {
  let cur = resolve(p);
  const tail = [];
  for (;;) {
    try { return join(realpathSync(cur), ...tail.reverse()); }
    catch { const up = dirname(cur); if (up === cur) return resolve(p); tail.push(basename(cur)); cur = up; }
  }
}
/** 能静态确定的路径才算数：变量、命令替换、花括号展开、~user 一律判不清。 */
const UNRESOLVABLE = /[$`{}]|^~[^/]/;
function pathOf(raw, cwd) {
  if (typeof raw !== 'string' || !raw || UNRESOLVABLE.test(raw)) return undefined;
  const p = raw.startsWith('~/') || raw === '~' ? join(homedir(), raw.slice(1)) : raw;
  return canon(isAbsolute(p) ? p : resolve(cwd, p));
}

/** 写文件类工具：目标必须在草稿目录里。 */
const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'notebookedit']);
const BASH_TOOLS = new Set(['bash']);
/** Codex 的补丁工具：一次能增、改、删、挪多个文件，目标写在补丁正文的文件头里。 */
const PATCH_TOOLS = new Set(['apply_patch']);
const PATCH_FILE_HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to): (.*)$/;

function isAllowedMemoryFile(target, memoryDirs) {
  if (!target || !target.endsWith('.md') || !memoryDirs?.length) return false;
  return memoryDirs.some((d) => {
    if (typeof d !== 'string' || !d) return false;
    const m = canon(d);
    if (!within(target, m) || target === m) return false;
    const rel = target.slice(m.length + (m.endsWith(sep) ? 0 : 1));
    return !rel.split(sep).includes('.git');
  });
}

/**
 * 返回拒绝原因；允许或与本规则无关的工具返回 undefined。
 * @param {string} toolName
 * @param {unknown} input
 * @param {{cwd: string; draftDir: string; memoryDirs?: readonly string[]}} ctx
 */
export function chatDraftViolation(toolName, input, ctx) {
  const name = String(toolName ?? '').toLowerCase();
  const draft = canon(ctx.draftDir);
  const args = input && typeof input === 'object' ? input : {};
  if (WRITE_TOOLS.has(name)) {
    const raw = [args.file_path, args.path, args.notebook_path].find((v) => typeof v === 'string' && v.length > 0);
    if (!raw) return deny('写文件缺少目标路径');
    const target = pathOf(raw.startsWith('@') ? raw.slice(1) : raw, ctx.cwd);
    if (target && name !== 'notebookedit' && isAllowedMemoryFile(target, ctx.memoryDirs)) return undefined;
    if (!target || !within(target, draft) || target === draft) return deny(`不能写 ${raw}`);
    return undefined;
  }
  if (PATCH_TOOLS.has(name)) {
    const patch = [args.command, args.patch, args.input].find((v) => typeof v === 'string' && v.length > 0);
    if (!patch) return deny('补丁内容为空，判断不了改哪些文件');
    const entries = patch.split(/\r?\n/).map((line) => {
      const m = PATCH_FILE_HEADER.exec(line);
      return m ? { op: m[1], raw: m[2].trim() } : undefined;
    }).filter((v) => v !== undefined);
    if (!entries.length) return deny('补丁里没有文件头，判断不了改哪些文件');
    for (const { op, raw } of entries) {
      const target = pathOf(raw, ctx.cwd);
      if (target && op !== 'Delete File' && isAllowedMemoryFile(target, ctx.memoryDirs)) continue;
      if (!target || !within(target, draft) || target === draft) return deny(`不能改 ${raw || '（空路径）'}`);
    }
    return undefined;
  }
  if (BASH_TOOLS.has(name)) {
    const command = typeof args.command === 'string' ? args.command : '';
    return commandViolation(command, { cwd: canon(ctx.cwd), draft, repoRoot: dirname(draft) });
  }
  return undefined;
}
/** 只看工具名：这个工具在问答阶段是否归草稿闸门管（写文件或跑命令）。 */
export function chatDraftGoverns(toolName) {
  const name = String(toolName ?? '').toLowerCase();
  return WRITE_TOOLS.has(name) || BASH_TOOLS.has(name) || PATCH_TOOLS.has(name);
}

/**
 * 出稿要读技能目录（SKILL.md、references/、scripts/）和草稿区：这些读取不用每次请人批准。
 * Read / Glob / Grep 的目标在 readRoots 或草稿目录里返回 true；其他读取照常走 runtime 自己的权限询问。
 * @param {string} toolName
 * @param {unknown} input
 * @param {{cwd: string; draftDir: string; readRoots?: string[]}} ctx
 */
export function chatDraftReadAllowed(toolName, input, ctx) {
  const name = String(toolName ?? '').toLowerCase();
  if (!['read', 'glob', 'grep'].includes(name)) return false;
  const args = input && typeof input === 'object' ? input : {};
  const raw = [args.file_path, args.path].find((v) => typeof v === 'string' && v.length > 0);
  if (!raw) return false;
  const target = pathOf(raw, ctx.cwd);
  if (!target) return false;
  return [ctx.draftDir, ...(ctx.readRoots ?? [])].some((root) => typeof root === 'string' && root && within(target, canon(root)));
}

/** 平台浏览器：只读动作（打开、查看、截图、换尺寸 / 主题）不用批准；点击、输入、上传只在当前打开的是本机预览页时不用批准。 */
const BROWSER_READ_ACTIONS = new Set(['open', 'inspect', 'query', 'viewport', 'theme', 'screenshot', 'close', 'read_link', 'read_chatgpt_share']);
const LOOPBACK = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
/**
 * @param {unknown} input 平台浏览器工具的参数
 * @param {string | undefined} currentUrl 本轮最近一次 open 的地址（宿主自己记，不信模型）
 */
export function chatDraftBrowserAllowed(input, currentUrl) {
  const args = input && typeof input === 'object' ? input : {};
  const action = typeof args.action === 'string' ? args.action : '';
  if (BROWSER_READ_ACTIONS.has(action)) return true;
  return ['click', 'fill', 'select', 'press', 'upload'].includes(action) && typeof currentUrl === 'string' && LOOPBACK.test(currentUrl);
}

/* ------------------------------ 命令解析 ------------------------------ */

/**
 * 按 ; & | && || 换行切段、按引号规则切词，重定向单独取出（op + target）。
 * 返回 undefined 表示判不清（命令替换、heredoc、未闭合引号）。
 */
function parse(command) {
  if (/`|\$\(|<\(|>\(/.test(command)) return undefined;
  const segs = [];
  let words = [], redirs = [], cur = '', has = false, quote = '';
  const push = () => { if (has) { words.push(cur); cur = ''; has = false; } };
  const save = () => { push(); if (words.length || redirs.length) segs.push({ words, redirs }); words = []; redirs = []; };
  const readWord = (i) => {
    let w = '', q = '', got = false;
    while (i < command.length && /[ \t]/.test(command[i])) i++;
    for (; i < command.length; i++) {
      const ch = command[i];
      if (q) { if (ch === q) { q = ''; continue; } if (ch === '\\' && q === '"' && i + 1 < command.length) { w += command[++i]; continue; } w += ch; continue; }
      if (ch === "'" || ch === '"') { q = ch; got = true; continue; }
      if (/[\s;&|<>]/.test(ch)) break;
      if (ch === '\\' && i + 1 < command.length) { w += command[++i]; got = true; continue; }
      w += ch; got = true;
    }
    return q ? { bad: true, i } : { w, got, i };
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) { quote = ''; continue; }
      if (ch === '\\' && quote === '"' && i + 1 < command.length) { cur += command[++i]; continue; }
      cur += ch; continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; has = true; continue; }
    if (ch === '\\' && i + 1 < command.length) { if (command[i + 1] === '\n') { i++; continue; } cur += command[++i]; has = true; continue; }
    if (ch === '>' || ch === '<' || (ch === '&' && command[i + 1] === '>')) {
      // fd 前缀（2>、1>>）并进这个重定向；其他紧挨着的词先收起来
      let op = '';
      if (has && /^\d+$/.test(cur)) { op = cur; cur = ''; has = false; } else push();
      let j = i;
      if (command[j] === '&') { op += '&'; j++; }
      op += command[j]; j++;
      while (j < command.length && (command[j] === '>' || command[j] === '<' || command[j] === '|')) { op += command[j]; j++; }
      if (/<</.test(op)) return undefined; // heredoc / herestring：正文判不清
      if (command[j] === '&') { op += '&'; j++; }
      const t = readWord(j);
      if (t.bad || !t.got) return undefined;
      redirs.push({ op, target: t.w });
      i = t.i - 1; continue;
    }
    if (ch === ';' || ch === '\n' || ch === '&' || ch === '|') {
      save();
      if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && (command[i + 1] === '|' || command[i + 1] === '&'))) i++;
      continue;
    }
    if (/\s/.test(ch)) { push(); continue; }
    cur += ch; has = true;
  }
  if (quote) return undefined;
  save();
  return segs;
}

/** 只读命令：参数里没有写入开关就放行。 */
const READ_ONLY = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'pwd', 'echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'cut', 'tr', 'jq', 'date', 'which', 'stat', 'file', 'du', 'tree', 'realpath', 'dirname', 'basename', 'diff', 'cmp', 'test', '[', 'true', 'false', 'nl', 'column', 'type', 'readlink', 'shasum', 'md5', 'sha256sum', 'less', 'more', 'ps', 'lsof', 'printenv']);
const LOOPBACK_URL = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
const CURL_VALUE_FLAGS = new Set(['-H', '--header', '-m', '--max-time', '--connect-timeout', '-A', '--user-agent', '-e', '--referer', '-w', '--write-out', '--retry', '--url']);
const CURL_WRITE_FLAGS = /^(?:-d|--data(?:-ascii|-binary|-raw|-urlencode)?|-F|--form|--form-string|-T|--upload-file|-o|--output|-O|--remote-name|--remote-name-all|-J|--remote-header-name|--json|-c|--cookie-jar|-K|--config|--output-dir|-L|--location)/;
function curlViolation(rest) {
  const urls = [];
  let method = 'GET';
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (!w.startsWith('-')) { urls.push(w); continue; }
    if (w === '--') { for (const tail of rest.slice(i + 1)) if (tail.startsWith('-')) return 'curl 参数无法静态确认'; else urls.push(tail); break; }
    if (w === '-X' || w === '--request') { method = String(rest[++i] ?? '').toUpperCase(); continue; }
    if (w.startsWith('--request=')) { method = w.slice('--request='.length).toUpperCase(); continue; }
    if (w.startsWith('-X') && w.length > 2) { method = w.slice(2).toUpperCase(); continue; }
    if (CURL_WRITE_FLAGS.test(w)) return 'curl 只允许只读 GET / HEAD，不能发送数据、指定请求方法或写文件';
    if (w === '--url') { const u = rest[++i]; if (typeof u === 'string' && u) urls.push(u); continue; }
    if (CURL_VALUE_FLAGS.has(w)) { i++; continue; }
    if (w.startsWith('--') && /^--(?:silent|show-error|fail|fail-with-body|include|head|verbose|compressed|globoff|http1\.1|http2|no-buffer|no-progress-meter)$/.test(w)) continue;
    if (w.startsWith('-') && !w.startsWith('--') && /^-[sSfiIvkgNq]+$/.test(w)) continue;
    if (/^--(?:max-time|connect-timeout|retry)=/.test(w) || /^--(?:header|user-agent|referer|write-out)=/.test(w)) continue;
    return 'curl 参数不在只读白名单内';
  }
  if (!['GET', 'HEAD'].includes(method)) return 'curl 只允许只读 GET / HEAD，不能发送数据、指定请求方法或写文件';
  if (!urls.length) return 'curl 需要明确的本机预览地址（127.0.0.1 / localhost / [::1]）';
  for (const u of urls) if (!LOOPBACK_URL.test(u)) return 'curl 只允许访问本机地址（127.0.0.1 / localhost / [::1]）';
  return undefined;
}
function sqliteViolation(rest) {
  let readonly = false;
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '-readonly') { readonly = true; continue; }
    if (['-header', '-noheader', '-json', '-csv', '-line', '-list', '-column', '-batch', '-bail', '-interactive', '-echo', '-stats'].includes(a)) continue;
    if (['-nullvalue', '-separator', '-newline'].includes(a)) { i++; continue; }
    if (a.startsWith('-')) return 'sqlite3 只允许 -readonly 与只读输出选项';
    positional.push(a);
  }
  if (!readonly) return 'sqlite3 只允许用 -readonly 以只读方式打开数据库';
  if (!positional.length) return 'sqlite3 缺少数据库路径';
  const sql = positional.slice(1).join(' ');
  if (!sql.trim()) return 'sqlite3 需要在内联 SQL 里给出只读查询（SELECT / PRAGMA），不支持交互式执行';
  const lines = sql.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.every((l) => /^\.(?:tables|schema|indexes|databases|dump|fullschema|show)\b[^;]*$/i.test(l))) return undefined;
  if (lines.some((l) => /^\./.test(l))) return 'sqlite3 不能执行会读写文件或外部命令的点命令';
  if (/\b(?:insert|update|delete|replace|create|drop|alter|detach|vacuum|reindex|attach)\b/i.test(sql)) return 'sqlite3 只允许 SELECT / PRAGMA 等只读查询，不能修改数据库';
  if (/\bpragma\b[^;]*=/i.test(sql)) return 'sqlite3 只允许只读 PRAGMA 查询，不能设置 PRAGMA';
  if (/\bload_extension\b/i.test(sql)) return 'sqlite3 不能加载扩展';
  if (!/^\s*(?:select|with|explain|pragma)\b/i.test(sql)) return 'sqlite3 只允许 SELECT / WITH / EXPLAIN / PRAGMA 只读查询';
  return undefined;
}
const FIND_WRITES = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls']);
const GIT_READ = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'blame', 'grep', 'shortlog', 'describe', 'cat-file', 'ls-tree', 'merge-base']);
/** Listing branches is safe; bare positional arguments can create a branch. Unknown flags fail closed. */
function gitListingAllowed(sub, args) {
  if (sub === 'worktree') return args[0] === 'list' && args.slice(1).every(a => ['--porcelain', '-z', '-v', '--verbose'].includes(a));
  if (sub !== 'branch') return false;
  let list = false;
  const positional = [];
  for (const a of args) {
    if (a === '--list' || a === '-l') { list = true; continue; }
    if (/^(?:-[arv]+|--all|--remotes|--verbose|--show-current|--no-color|--color=never|--no-column|--no-abbrev|--abbrev=\d+|--sort=.+|--format=.+)$/.test(a)) continue;
    if (a.startsWith('-')) return false;
    positional.push(a);
  }
  return !positional.length || list;
}
/** 只能动草稿目录里的东西（全部路径参数都在草稿区）。 */
const DRAFT_FILE_OPS = new Set(['mkdir', 'mv', 'rm', 'touch', 'rmdir']);

/** `timeout` / `gtimeout` [选项] 时长 命令…：剥掉限时包装，返回里面的命令；格式不对返回 undefined。 */
const TIMEOUT_NAMES = new Set(['timeout', 'gtimeout']);
const TIMEOUT_VALUE_FLAGS = new Set(['-s', '--signal', '-k', '--kill-after']);
const TIMEOUT_FLAGS = /^(?:--preserve-status|--foreground|-v|--verbose|-f|-p|--signal=.+|--kill-after=.+|-s.+|-k.+)$/;
function unwrapTimeout(words) {
  let cur = words;
  for (;;) {
    const head = cur[0] ?? '';
    if (!TIMEOUT_NAMES.has(head.includes('/') ? head.slice(head.lastIndexOf('/') + 1) : head)) return cur;
    let i = 1;
    while (i < cur.length && cur[i].startsWith('-')) {
      if (cur[i] === '--') { i++; break; }
      if (TIMEOUT_VALUE_FLAGS.has(cur[i])) { i += 2; continue; }
      if (!TIMEOUT_FLAGS.test(cur[i])) return undefined;
      i++;
    }
    if (!/^\d+(?:\.\d+)?[smhd]?$/.test(cur[i] ?? '') || i + 1 >= cur.length) return undefined;
    cur = cur.slice(i + 1);
  }
}

function positional(words) { return words.filter((w) => !w.startsWith('-')); }
function flagValue(words, flag) {
  for (let i = 0; i < words.length; i++) {
    if (words[i] === flag) return { present: true, value: words[i + 1] };
    if (words[i].startsWith(flag + '=')) return { present: true, value: words[i].slice(flag.length + 1) };
  }
  return { present: false };
}

function commandViolation(command, ctx) {
  if (!command.trim()) return deny('命令为空');
  const segs = parse(command);
  if (!segs) return deny('命令里有命令替换、heredoc 或未闭合的引号，判断不了会写到哪里（写文件请用写文件工具）');
  let cwd = ctx.cwd;
  for (const { words, redirs } of segs) {
    for (const r of redirs) {
      if (r.op.includes('<') && !r.op.includes('>')) continue;
      if (/&$/.test(r.op) && /^(?:\d+|-)$/.test(r.target)) continue; // 2>&1、>&-
      if (r.target === '/dev/null') continue;
      const t = pathOf(r.target, cwd);
      if (!t || !within(t, ctx.draft) || t === ctx.draft) return deny(`输出重定向只能写到草稿目录里（${r.target}）`);
    }
    if (!words.length) continue;
    const inner = unwrapTimeout(words);
    if (!inner) return deny('timeout 后面要跟时长和一条命令');
    if (!inner.length) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(inner[0])) return deny('命令前不能设置环境变量');
    const [head, ...rest] = inner;
    const name = head.includes('/') ? head.slice(head.lastIndexOf('/') + 1) : head;
    if (name === 'cd') {
      if (inner !== words) return deny('timeout 里不能 cd');
      const next = rest.length ? pathOf(rest[0], cwd) : canon(homedir());
      if (!next) return deny(`判断不了 cd 去哪（${rest[0]}）`);
      cwd = next; continue;
    }
    if (name === 'node') {
      const why = scriptViolation(rest, cwd, ctx);
      if (why) return deny(why);
      continue;
    }
    if (/^python(?:3(?:\.\d+)?)?$/.test(name)) {
      const paths = pythonReadOnlyPaths(rest);
      if (!paths) return deny('Python 只能用 -I -S -B -c 运行可静态确认的读取和 JSON 分析；不支持的脚本请改用文件读取工具或 jq');
      for (const raw of paths) {
        const p = pathOf(raw, cwd);
        if (!p || /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.ssh|\.aws|\.gnupg|credentials(?:\.[^/]*)?|secrets?(?:\.[^/]*)?|tokens?(?:\.[^/]*)?|id_(?:rsa|ed25519)|[^/]+\.(?:pem|key|p12|pfx))(?:\/|$)/i.test(p)) return deny('Python 读取的路径无法确定或涉及密钥，请走对应文件读取与授权流程');
      }
      continue;
    }
    if (name === 'env') {
      for (let i = 0; i < rest.length; i++) {
        const w = rest[i];
        if (w === '-u' || w === '--unset') { i++; continue; }
        if (/^-[0i]+$/.test(w) || w === '--null' || /^--(?:null|ignore-environment|unset=.+)$/.test(w)) continue;
        return deny('env 只允许查看环境变量，不能借它执行命令');
      }
      continue;
    }
    if (name === 'curl') {
      const why = curlViolation(rest);
      if (why) return deny(why);
      continue;
    }
    if (name === 'sqlite3') {
      const why = sqliteViolation(rest);
      if (why) return deny(why);
      continue;
    }
    if (READ_ONLY.has(name)) {
      if (name === 'rg' && rest.some((w) => w === '--pre' || w.startsWith('--pre='))) return deny('rg --pre 会执行外部程序');
      continue;
    }
    if (name === 'find') {
      if (rest.some((w) => FIND_WRITES.has(w))) return deny('find 不能带删除或执行类开关');
      continue;
    }
    if (name === 'sed') {
      if (rest.some((w) => /^-[a-zA-Z]*i/.test(w) || w.startsWith('--in-place'))) return deny('sed 不能原地改文件');
      if (rest.some((w) => !w.startsWith('-') && /(?:^|[;}\n]\s*|\/[gpIi0-9]*)[we]\s/.test(w))) return deny('sed 脚本里不能写文件或执行命令');
      continue;
    }
    if (name === 'sort') {
      if (rest.some((w) => /^-[a-zA-Z]*o/.test(w) || w.startsWith('--output'))) return deny('sort 不能写到文件');
      continue;
    }
    if (name === 'uniq') {
      if (positional(rest).length > 1) return deny('uniq 不能写到文件');
      continue;
    }
    if (name === 'git') {
      let i = 0;
      while (i < rest.length && rest[i].startsWith('-')) { i += rest[i] === '-C' || rest[i] === '-c' ? 2 : 1; }
      if (rest.slice(0, i).some((w) => w === '-c' || w.startsWith('--exec-path') || w.startsWith('--git-dir') || w.startsWith('--work-tree'))) return deny('git 不能改配置或指定其他仓库');
      const sub = rest[i];
      if (!sub || !GIT_READ.has(sub) && !gitListingAllowed(sub, rest.slice(i + 1))) return deny(`git ${sub ?? ''} 不是只读操作`.trim());
      if (rest.slice(i + 1).some((w) => w === '--output' || w.startsWith('--output=') || w === '-o' || w === '--ext-diff' || w.startsWith('--textconv'))) return deny('git 不能写到文件或调用外部程序');
      continue;
    }
    if (name === 'cp') {
      const args = positional(rest);
      const dest = args.length >= 2 ? pathOf(args[args.length - 1], cwd) : undefined;
      if (rest.some((w) => w === '-t' || w.startsWith('--target-directory'))) return deny('cp 请把目标写在最后');
      if (!dest || !within(dest, ctx.draft) || dest === ctx.draft) return deny('cp 只能复制到草稿目录里');
      continue;
    }
    if (DRAFT_FILE_OPS.has(name)) {
      const args = positional(rest);
      if (!args.length) return deny(`${name} 缺少路径`);
      for (const a of args) {
        const p = pathOf(a, cwd);
        if (!p || !within(p, ctx.draft) || (p === ctx.draft && name !== 'mkdir')) return deny(`${name} 只能操作草稿目录里的文件（${a}）`);
      }
      continue;
    }
    if (name === 'gwscli') return 'CHAT_DRAFT_ONLY：问答阶段不能直接运行 gwscli；邮件读取与附件下载请走 capability_search → capability_describe → capability_invoke（google.mailbox.threads / google.mailbox.message / google.mailbox.attachment），报告导入走 local.policy-book.reports 的业务授权。操作被拒后说明受阻步骤和原因，不得绕过拒绝。';
    return deny(`不能运行 ${name}，只能跑界面打磨的出稿脚本（${CHAT_DRAFT_SCRIPTS.join(' / ')}）和只读命令`);
  }
  return undefined;
}

/** 可以在问答阶段跑的现代网页写法只读查询子命令（skills/platform/modern-web-guidance/mwg.mjs 或 scripts/design-mwg.mjs） */
const MWG_READ_SUBCOMMANDS = new Set(['status', 'search', 'retrieve', 'list', 'scan', 'baseline']);

/** 判断一条命令是否为只读的 Modern Web Guidance 查询（不依赖草稿区开关，纯只读问答也放行）。 */
export function isMwgReadOnlyCommand(command, cwd) {
  if (typeof command !== 'string' || !command.trim()) return false;
  const segs = parse(command);
  if (!segs || !segs.length) return false;
  let curCwd = canon(cwd);
  let sawMwg = false;
  for (const { words, redirs } of segs) {
    if (redirs.some((r) => !(r.op.includes('<') && !r.op.includes('>')) && !(/&$/.test(r.op) && /^(?:\d+|-)$/.test(r.target)) && r.target !== '/dev/null')) return false;
    if (!words.length) continue;
    const inner = unwrapTimeout(words);
    if (!inner || !inner.length) return false;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(inner[0])) return false;
    const [head, ...rest] = inner;
    const name = head.includes('/') ? head.slice(head.lastIndexOf('/') + 1) : head;
    if (name === 'cd') {
      if (inner !== words) return false;
      const next = rest.length ? pathOf(rest[0], curCwd) : canon(homedir());
      if (!next) return false;
      curCwd = next;
      continue;
    }
    if (name !== 'node') {
      if (READ_ONLY.has(name) && !(name === 'rg' && rest.some((w) => w === '--pre' || w.startsWith('--pre=')))) continue;
      return false;
    }
    const [scriptRaw, ...args] = rest;
    if (!scriptRaw || scriptRaw.startsWith('-')) return false;
    const script = pathOf(scriptRaw, curCwd);
    if (!script || script.split(sep).includes(CHAT_DRAFT_DIRNAME)) return false;
    if (!(/[\\/]skills[\\/]platform[\\/]modern-web-guidance[\\/]mwg\.mjs$/.test(script) || /[\\/]scripts[\\/]design-mwg\.mjs$/.test(script))) return false;
    if (!args.some((w) => w === '--help' || w === '-h')) {
      if (args.some((w) => w === '--write' || w.startsWith('--write='))) return false;
      const sub = args.find((w) => !w.startsWith('-'));
      if (!sub || !MWG_READ_SUBCOMMANDS.has(sub)) return false;
    }
    sawMwg = true;
  }
  return sawMwg;
}

/** `node <技能目录>/scripts/<出稿脚本>.mjs …` 或只读平台技能脚本（如 `modern-web-guidance/mwg.mjs`）：写入位置必须落在本仓库的草稿目录。 */
function scriptViolation(rest, cwd, ctx) {
  const [scriptRaw, ...args] = rest;
  if (!scriptRaw || scriptRaw.startsWith('-')) return 'node 只能直接运行出稿脚本，不能带运行参数';
  const script = pathOf(scriptRaw, cwd);
  if (!script) return `node 只能运行界面打磨的出稿脚本（${CHAT_DRAFT_SCRIPTS.join(' / ')}）`;
  // 草稿目录模型自己能写：里面的同名脚本不算平台脚本
  if (within(script, ctx.draft)) return '不能运行草稿目录里的脚本';
  if (/[\\/]scripts[\\/]runtime-record\.mjs$/.test(script)) {
    return '问答阶段不能直接运行 runtime-record.mjs；新建笔记 / 待办 / 日程请走能力网关（capability_search → capability_describe → capability_invoke，调用 local.notes.entries 或 local.calendar.events）申请独立业务写入授权';
  }
  if (/[\\/]skills[\\/]platform[\\/]modern-web-guidance[\\/]mwg\.mjs$/.test(script) || /[\\/]scripts[\\/]design-mwg\.mjs$/.test(script)) {
    if (args.some((w) => w === '--help' || w === '-h')) return undefined;
    if (args.some((w) => w === '--write' || w.startsWith('--write='))) return 'mwg.mjs 在问答阶段不能 --write';
    const sub = args.find((w) => !w.startsWith('-'));
    if (!sub || !MWG_READ_SUBCOMMANDS.has(sub)) return `mwg.mjs 在问答阶段只允许只读子命令（${[...MWG_READ_SUBCOMMANDS].join(' / ')}）`;
    return undefined;
  }
  const m = /[\\/]skills[\\/]platform[\\/]ui-design-refinement[\\/]scripts[\\/]([a-z-]+)\.mjs$/.exec(script);
  if (!m || !CHAT_DRAFT_SCRIPTS.includes(m[1])) return `node 只能运行界面打磨的出稿脚本（${CHAT_DRAFT_SCRIPTS.join(' / ')}）`;
  // 只查看帮助：不写任何文件，直接放行（capture-page --help 不带 --out 也允许）
  if (args.some((w) => w === '--help' || w === '-h')) return undefined;
  const repoCwd = flagValue(args, '--cwd');
  const base = repoCwd.present ? pathOf(repoCwd.value, cwd) : cwd;
  // 脚本按 git 顶层找草稿目录：工作目录必须就是本仓库（其他会话的 worktree 是另一个仓库顶层）
  if (!base || !within(base, ctx.repoRoot) || within(base, join(ctx.repoRoot, '.pi-worktrees'))) return '出稿脚本只能在本仓库里运行';
  for (const flag of ['--runs-dir', '--out']) {
    const v = flagValue(args, flag);
    if (!v.present) continue;
    const p = pathOf(v.value, cwd);
    if (!p || !within(p, ctx.draft) || p === ctx.draft && flag === '--out') return `${flag} 只能指向草稿目录`;
  }
  if (m[1] === 'capture-page' && !flagValue(args, '--out').present) return 'capture-page 要用 --out 指定草稿目录里的文件';
  if (m[1] === 'style') {
    const sub = args.find((w) => !w.startsWith('-'));
    if (sub !== 'read' && sub !== 'audit') return `style.mjs 在问答阶段只能 read / audit（${sub ?? '缺少子命令'} 会改应用文件）`;
    if (args.some((w) => w === '--write' || w.startsWith('--write='))) return 'style.mjs 在问答阶段不能 --write';
  }
  return undefined;
}

/* ------------------------------ 到沙箱外执行（Codex） ------------------------------ */

/** Codex 把模型的命令包成 `/bin/zsh -lc '<命令>'` 再来申请：剥掉这层外壳；不是这种形状就按原样判断。 */
const SHELL_WRAPPERS = new Set(['sh', 'bash', 'zsh']);
function unwrapShell(command) {
  const segs = parse(command);
  if (!segs || segs.length !== 1 || segs[0].redirs.length || segs[0].words.length !== 3) return command;
  const [shell, flag, inner] = segs[0].words;
  const name = shell.includes('/') ? shell.slice(shell.lastIndexOf('/') + 1) : shell;
  return SHELL_WRAPPERS.has(name) && (flag === '-lc' || flag === '-c') ? inner : command;
}

/**
 * 问答阶段 Codex 申请到沙箱外执行一条命令时，平台能不能直接批准（不问人）。
 * 只认两条、且必须是单独一条命令（不能用 ; && | 接别的命令）：
 *   - `node <技能>/scripts/capture-page.mjs …`：导出真实页面要起无头浏览器，Codex 的沙箱里起不来；
 *   - `node <技能>/scripts/start-target.mjs --stop …`：沙箱里的命令停不了另一条命令起的预览服务。
 * 命令本身还要先过草稿区规则（脚本是平台技能里的那份、--out / --runs-dir 落在草稿目录）。其他一律不批。
 * @param {unknown} command 申请里的命令原文
 * @param {{cwd: string; draftDir: string}} ctx
 */
export function chatDraftEscalationAllowed(command, ctx) {
  if (typeof command !== 'string' || !command.trim()) return false;
  const inner = unwrapShell(command);
  if (chatDraftViolation('bash', { command: inner }, ctx)) return false;
  const segs = parse(inner);
  if (!segs || segs.length !== 1) return false;
  const words = unwrapTimeout(segs[0].words);
  if (!words || words.length < 2) return false;
  const head = words[0].includes('/') ? words[0].slice(words[0].lastIndexOf('/') + 1) : words[0];
  if (head !== 'node') return false;
  const script = /[\\/]([a-z-]+)\.mjs$/.exec(words[1])?.[1];
  if (script === 'capture-page') return true;
  return script === 'start-target' && words.slice(2).includes('--stop');
}

/**
 * Codex PreToolUse 钩子（chat-draft-codex-hook.mjs）用：按 Codex 报上来的工具名套草稿区规则，返回拒绝原因。
 * 执行命令报成 Bash，补丁报成 apply_patch（Codex 0.178 实测）。别的版本换了名字时，只要参数里带 command
 * 就按命令判断；MCP 工具（mcp__ 开头）不归这里管。
 * @param {unknown} value 钩子标准输入里的 JSON
 * @param {string} draftDir
 * @param {readonly string[]} [memoryDirs]
 */
export function codexDraftHookViolation(value, draftDir, memoryDirs = []) {
  const v = value && typeof value === 'object' ? value : {};
  const tool = String(v.tool_name ?? '').toLowerCase();
  const input = v.tool_input && typeof v.tool_input === 'object' ? v.tool_input : {};
  const ctx = { cwd: typeof v.cwd === 'string' && v.cwd ? v.cwd : dirname(draftDir), draftDir, ...(memoryDirs.length ? { memoryDirs } : {}) };
  if (tool.startsWith('mcp__')) return undefined;
  if (tool === 'apply_patch') return chatDraftViolation('apply_patch', input, ctx);
  // 命令是数组（不经 shell）时拼不回原样：当成空命令拒绝
  if (tool === 'bash' || 'command' in input) return chatDraftViolation('bash', { command: typeof input.command === 'string' ? input.command : '' }, ctx);
  return undefined;
}
