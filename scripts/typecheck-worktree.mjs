#!/usr/bin/env node
// 在会话 worktree 里做「和部署门禁同口径」的全仓类型检查。
//
// worktree 没有自己的 node_modules，`@pi-agent/*` 会向上解析到主检出目录那份代码：直接跑 `tsc -p tsconfig.json`
// 会混进十几条「Types have separate declarations of a private property」之类的环境报错，
// 也看不到「改了包的接口、调用方跟着改了」这类改动的真实结果（调用方对着的还是主目录的旧接口）。
// 这里临时生成一份 tsconfig，把 `@pi-agent/*` 指回本目录自己的包源码，再跑 tsc：输出里剩下的就是这份代码真正的类型错误。
//
//   node scripts/typecheck-worktree.mjs                 检查当前目录所在的仓库 / worktree；有错误退出 1
//   node scripts/typecheck-worktree.mjs --json          机器可读（{ ok, total, errors, files, ms }）
//   node scripts/typecheck-worktree.mjs --cwd <目录>     检查别的目录
//
// 平台在登记部署时也用它（apps/web/src/deploy-typecheck.ts）：宿主跑的是线上槽位里的这份脚本和宿主自己的 tsc，
// 只把会话 worktree 当数据读，不执行其中任何脚本；临时 tsconfig 写在系统临时目录，不往 worktree 里放文件。
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKSPACE_DIRS = ['packages', 'apps'];
const TSC_LINE = /^(?<file>[^\s(][^(]*)\((?<line>\d+),(?<col>\d+)\): error (?<code>TS\d+): (?<message>.*)$/;
export const MAX_REPORTED_ERRORS = 20;

/** 包的入口文件（相对包目录）：exports["."] 的 types / import / default，其次 types、main，最后 src/index.ts。 */
function packageEntry(pkg) {
  const dot = pkg.exports && typeof pkg.exports === 'object' && !Array.isArray(pkg.exports) ? pkg.exports['.'] ?? pkg.exports : pkg.exports;
  const pick = typeof dot === 'string' ? dot : dot && typeof dot === 'object' ? dot.types ?? dot.import ?? dot.default : undefined;
  const entry = [pick, pkg.types, pkg.main].find(v => typeof v === 'string' && v) ?? 'src/index.ts';
  return entry.replace(/^\.\//, '');
}

/** 本目录里所有 `@pi-agent/*` 包 → 入口源码路径（相对仓库根）。只读 package.json，不看 node_modules 里的链接。 */
export function workspacePaths(cwd) {
  const paths = {};
  for (const group of WORKSPACE_DIRS) {
    let names = [];
    try { names = readdirSync(join(cwd, group)); } catch { continue; }
    for (const name of names.sort()) {
      let pkg;
      try { pkg = JSON.parse(readFileSync(join(cwd, group, name, 'package.json'), 'utf8')); } catch { continue; }
      if (typeof pkg?.name !== 'string' || !pkg.name.startsWith('@pi-agent/')) continue;
      const entry = packageEntry(pkg);
      if (existsSync(join(cwd, group, name, entry))) paths[pkg.name] = [`${group}/${name}/${entry}`];
    }
  }
  return paths;
}

/** 从 dir 往上找第一个存在的 node_modules/<rel>。 */
function findUp(dir, rel) {
  for (let cur = resolve(dir); ; cur = dirname(cur)) {
    const candidate = join(cur, 'node_modules', rel);
    if (existsSync(candidate)) return candidate;
    if (dirname(cur) === cur) return undefined;
  }
}

/** tsc 的纯文本输出 → 错误列表（路径相对 cwd）。续行（缩进的补充说明）并进上一条。 */
export function parseTscOutput(text, cwd) {
  const errors = [];
  for (const line of String(text).split('\n')) {
    const m = TSC_LINE.exec(line);
    if (m) {
      const file = isAbsolute(m.groups.file) && cwd && m.groups.file.startsWith(`${cwd}/`) ? m.groups.file.slice(cwd.length + 1) : m.groups.file;
      errors.push({ file, line: Number(m.groups.line), col: Number(m.groups.col), code: m.groups.code, message: m.groups.message });
    }
  }
  return errors;
}

/**
 * 跑一次类型检查。
 * @param {{cwd:string, tsc?:string, timeoutMs?:number, maxErrors?:number}} input tsc 不给就从 cwd 往上找 typescript（会话自查用）；宿主调用时显式传自己的 tsc。
 *   maxErrors：最多带回多少条错误（默认 MAX_REPORTED_ERRORS）；调用方要按文件再筛选时传大一些，免得要找的那几条被截掉
 * @returns {Promise<{ok:true, ms:number, skipped?:string}|{ok:false, ms:number, total:number, errors:{file:string,line:number,col:number,code:string,message:string}[], files:string[]}|{ok:null, ms:number, reason:string}>}
 *   ok:null = 没跑成（超时、找不到 tsc、tsc 异常退出却没有可解析的错误）：调用方不要把它当成「有类型错误」
 */
export async function typecheckWorktree({ cwd, tsc, timeoutMs = 180_000, maxErrors = MAX_REPORTED_ERRORS }) {
  const started = Date.now();
  const done = (r) => ({ ...r, ms: Date.now() - started });
  cwd = resolve(cwd);
  if (!existsSync(join(cwd, 'tsconfig.json'))) return done({ ok: true, skipped: '没有 tsconfig.json' });
  let bin = tsc;
  if (!bin) { try { bin = createRequire(join(cwd, 'package.json')).resolve('typescript/bin/tsc'); } catch { /* 下面报 */ } }
  if (!bin || !existsSync(bin)) return done({ ok: null, reason: '找不到 typescript' });
  let root;
  try { root = JSON.parse(readFileSync(join(cwd, 'tsconfig.json'), 'utf8')); } catch { return done({ ok: null, reason: 'tsconfig.json 读不出来' }); }
  const abs = (p) => (isAbsolute(p) || p.startsWith('**') ? p : join(cwd, p));
  const types = findUp(cwd, '@types');
  const dir = mkdtempSync(join(tmpdir(), 'typecheck-worktree-'));
  const project = join(dir, 'tsconfig.json');
  writeFileSync(project, JSON.stringify({
    extends: join(cwd, 'tsconfig.json'),
    compilerOptions: { baseUrl: cwd, paths: workspacePaths(cwd), ...(types ? { typeRoots: [types] } : {}) },
    // include / exclude 不继承相对位置：按仓库根重写成绝对路径
    ...(Array.isArray(root.include) ? { include: root.include.map(abs) } : { include: [join(cwd, '**/*.ts')] }),
    ...(Array.isArray(root.exclude) ? { exclude: root.exclude.map(abs) } : {}),
  }));
  try {
    const { code, out, timedOut } = await new Promise((resolveRun) => {
      // --incremental false：不让被检查目录里的配置指挥 tsc 往别处写构建缓存
      const child = spawn(process.execPath, [bin, '-p', project, '--noEmit', '--pretty', 'false', '--incremental', 'false'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', timedOut = false;
      const cap = (chunk) => { if (out.length < 8 * 1024 * 1024) out += chunk; };
      child.stdout.on('data', cap); child.stderr.on('data', cap);
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
      child.on('error', (e) => { clearTimeout(timer); resolveRun({ code: null, out: String(e?.message ?? e), timedOut }); });
      child.on('close', (code) => { clearTimeout(timer); resolveRun({ code, out, timedOut }); });
    });
    if (timedOut) return done({ ok: null, reason: `类型检查超过 ${Math.round(timeoutMs / 1000)} 秒` });
    if (code === 0) return done({ ok: true });
    const errors = parseTscOutput(out, cwd);
    if (!errors.length) return done({ ok: null, reason: `tsc 异常退出（退出码 ${code}）` });
    return done({ ok: false, total: errors.length, errors: errors.slice(0, maxErrors), files: [...new Set(errors.map(e => e.file))] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const opt = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const r = await typecheckWorktree({ cwd: opt('--cwd') ?? process.cwd(), ...(opt('--tsc') ? { tsc: opt('--tsc') } : {}) });
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else if (r.ok === true) console.log(r.skipped ? `类型检查：跳过（${r.skipped}）。` : `类型检查：通过（${(r.ms / 1000).toFixed(1)} 秒）。`);
  else if (r.ok === null) console.error(`类型检查：没跑成（${r.reason}）。`);
  else {
    console.error(`类型检查：${r.total} 处错误，涉及 ${r.files.length} 个文件${r.total > r.errors.length ? `（只列前 ${r.errors.length} 处）` : ''}：`);
    for (const e of r.errors) console.error(`  ${e.file}(${e.line},${e.col}): ${e.code} ${e.message}`);
  }
  process.exit(r.ok === true ? 0 : r.ok === null ? 2 : 1);
}
