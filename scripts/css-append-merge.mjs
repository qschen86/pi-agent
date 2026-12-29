// 样式表「两边都是纯追加」冲突的三方合并（部署登记变基 + 守候进程集成共用）。
//
// 用 git merge-file（diff3）得到和 git 一样的冲突块，每个冲突块都必须满足才合并：
//   - base 段为空：两边都只是在同一处新增行，没有改 / 删原有行；
//   - 插入点在样式表顶层（花括号深度 0，不在注释 / 字符串里）：不是往同一条规则里各加属性；
//   - 两边新增的内容各自花括号配平、不留未闭合的注释 / 字符串。
// 合并结果 = 已在目标分支上的一段（ours）在前、正要并进来的一段（theirs）在后。任何一块不满足就返回 undefined，交回会话。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 哪些冲突文件走这条规则：仓库里的 .css 文件 */
export const isAppendMergeableCss = (file) => /\.css$/i.test(String(file ?? ''));

/**
 * 扫一段 CSS，返回扫完后的花括号深度和词法状态；中途深度变负返回 undefined。
 * state：{ depth, mode: 'code' | 'comment' | '"' | "'" }
 */
export function scanCss(text, state = { depth: 0, mode: 'code' }) {
  let { depth, mode } = state;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (mode === 'comment') { if (c === '*' && text[i + 1] === '/') { mode = 'code'; i++; } continue; }
    if (mode === '"' || mode === "'") {
      if (c === '\\') { i++; continue; }
      if (c === mode || c === '\n') mode = 'code';
      continue;
    }
    if (c === '/' && text[i + 1] === '*') { mode = 'comment'; i++; continue; }
    if (c === '"' || c === "'") { mode = c; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return undefined;
  }
  return { depth, mode };
}

const atTopLevel = (state) => state && state.depth === 0 && state.mode === 'code';
const balanced = (lines) => atTopLevel(scanCss(lines.length ? `${lines.join('\n')}\n` : ''));

/** 解析 diff3 冲突输出；只要有一块不是顶层纯追加就返回 undefined */
export function resolveAppendOnlyConflicts(text) {
  const lines = text.split('\n'), out = [];
  let hunks = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!/^<{7}(?: |$)/.test(lines[i])) { out.push(lines[i]); continue; }
    const ours = [], base = [], theirs = [];
    let phase = 'ours';
    for (i++; i < lines.length; i++) {
      const line = lines[i];
      if (phase === 'ours' && /^\|{7}(?: |$)/.test(line)) { phase = 'base'; continue; }
      if (phase === 'base' && /^={7}$/.test(line)) { phase = 'theirs'; continue; }
      if (phase === 'theirs' && /^>{7}(?: |$)/.test(line)) { phase = 'done'; break; }
      if (/^(?:<{7}|\|{7}|={7}|>{7})(?: |$)/.test(line) && phase !== 'base') return undefined;
      (phase === 'ours' ? ours : phase === 'base' ? base : theirs).push(line);
    }
    // 没有 base 段（不是 diff3 输出）、或 base 段有内容（有一边改 / 删了原有行）都不合
    if (phase !== 'done' || base.length) return undefined;
    if (!atTopLevel(scanCss(out.length ? `${out.join('\n')}\n` : ''))) return undefined;
    if (!balanced(ours) || !balanced(theirs)) return undefined;
    out.push(...ours, ...theirs); hunks++;
  }
  return hunks ? out.join('\n') : undefined;
}

/**
 * 三方合并样式表（参数是三方原文，不是带冲突标记的文件）。
 * 返回合并后的全文；没有冲突时返回 git 的干净合并结果；有冲突但不全是顶层纯追加时返回 undefined。
 */
export function mergeAppendOnlyCss({ base, ours, theirs }) {
  if (typeof base !== 'string' || typeof ours !== 'string' || typeof theirs !== 'string') return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'css-merge-'));
  try {
    const [o, b, t] = ['ours', 'base', 'theirs'].map((name, i) => { const f = join(dir, name); writeFileSync(f, [ours, base, theirs][i]); return f; });
    try {
      return execFileSync('git', ['merge-file', '-p', '--diff3', '-L', 'ours', '-L', 'base', '-L', 'theirs', o, b, t], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      // 退出码 = 冲突块数（1..127）；负数 / 更大的是出错
      if (!(e.status > 0 && e.status < 128) || typeof e.stdout !== 'string') return undefined;
      return resolveAppendOnlyConflicts(e.stdout);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
