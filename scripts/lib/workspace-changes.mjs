/**
 * 工作区改动快照的共享实现（R1「按结果认定改动」与宿主 scripts/ui-evidence.mjs 共用）。
 * 未提交改动按 git status 的路径 + 文件 mtime/大小做前后快照对比；本分支自己的提交按第一父链取路径；两边取并集。
 */
import { statSync } from "node:fs";
import { join } from "node:path";

export const MAX_WORKSPACE_FILES = 3000;
export const signatureOf = (file) => {
  try { const s = statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return "gone"; }
};

const unquoteGitPath = (p) => {
  const s = String(p ?? "");
  if (!s.startsWith('"') || !s.endsWith('"')) return s;
  try { return JSON.parse(s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8))).replace(/\\"/g, '"')); } catch { return s; }
};

/** 解析 `git status --porcelain=v1 -z` 输出里的路径（含空格/中文时也稳定）。 */
export function parsePorcelainZ(output) {
  const out = [];
  const recs = String(output ?? "").split("\0");
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r || r.length < 4) continue;
    out.push(unquoteGitPath(r.slice(3)));
    if (r[0] === "R" || r[0] === "C") i++;
  }
  return out;
}

export function snapshotFromGitState(state, maxFiles = MAX_WORKSPACE_FILES) {
  if (!state) return undefined;
  const files = new Map();
  for (const p of (state.dirty ?? []).slice(0, maxFiles)) files.set(p, signatureOf(join(state.root, p)));
  return { root: state.root, head: state.head ?? "", files };
}

/** 两次快照之间未提交文件的变化：新出现的、或修改时间 / 大小变了的。开始时就脏、之后没再动的不算。 */
export function dirtyChanges(before, after) {
  return [...after.files].filter(([path, sig]) => before.files.get(path) !== sig).map(([path]) => path);
}

/** 与 R1 一致：未提交变化 + 期间本分支自己提交的路径，取并集。 */
export function unionChangedFiles(dirty = [], committed = []) {
  const out = new Set([...(dirty ?? [])]);
  for (const p of committed ?? []) if (p) out.add(p);
  return [...out];
}

export function parseCommitPaths(output) {
  return String(output ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
}
