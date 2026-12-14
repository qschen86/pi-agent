/**
 * 登记部署时的类型检查（研发 harness：秒级能查出的问题不进排队）。
 *
 * 以前类型错误要等排队、预发门禁跑到类型检查那一步才发现，再唤醒会话修一轮；类型检查本身只要十几秒。
 * 宿主在回合结束后预查，登记时核对提交并变基后的内容：没过就不登记，直接让会话修（复用门禁失败后的自动修复重试），修好自动重新登记。
 *
 * - 宿主跑的是线上槽位里的 scripts/typecheck-worktree.mjs 和宿主自己的 tsc；会话 worktree 只当数据读。
 * - 只在这次改动涉及 TypeScript / 包配置时才跑；回合结束预查的代码树和基线都与部署匹配，就不重复跑。
 * - 只按「这次改动的文件里有类型错误」拦：错误全在没动过的文件里，可能是 main 本身就红，也可能是连带影响，交给正式门禁判（它会对比线上）。
 * - 没跑成（超时、找不到 tsc）不拦：照常登记，由正式门禁兜底。
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { typecheckWorktree, type TscError, type TypecheckResult } from "../../../scripts/typecheck-worktree.mjs";

export interface TypecheckBlock { total: number; errors: TscError[]; files: string[]; ms: number }
interface CheckInput {
  sessionId: string; worktree: string; changed: string[];
  base?: string; tree?: string;
  snapshot?: () => Promise<string>;
  progress?: (phase: "checking" | "joining") => void;
}
export interface DeployTypecheck {
  (input: CheckInput): Promise<TypecheckBlock | undefined>;
  /** 仅能安全缓存结果的检查器才提供后台入口。 */
  warm?: (input: CheckInput & { snapshot: () => Promise<string> }) => Promise<void>;
}

/** 这次改动会不会影响类型检查结果：TS 源码、类型声明、tsconfig、包清单 */
export const affectsTypes = (path: string): boolean => /\.(?:m|c)?tsx?$/.test(path) || /(?:^|\/)(?:tsconfig[^/]*\.json|package\.json)$/.test(path);

/** 记进状态、发给会话的错误条数上限（total 仍是实际数量） */
export const MAX_BLOCK_ERRORS = 20;
/** 向 tsc 要多少条：要先按「这次改动的文件」筛，不能让别处的错误把名额占满 */
const SCAN_ERRORS = 2000;

/** 只留这次改动的文件里的错误；一个都没有就不拦 */
export function blockingErrors(result: TypecheckResult, changed: string[]): TypecheckBlock | undefined {
  if (result.ok !== false) return undefined;
  const mine = new Set(changed);
  const errors = result.errors.filter((e) => mine.has(e.file));
  if (!errors.length) return undefined;
  return { total: errors.length, errors: errors.slice(0, MAX_BLOCK_ERRORS), files: [...new Set(errors.map((e) => e.file))], ms: result.ms };
}

// 槽位及 tsc 在进程内固定。依赖重新安装时拒绝沿用之前的结果。
function dependencies(cwd: string): string {
  return ["node_modules", "../../node_modules", "../../node_modules/.package-lock.json"].map(path => {
    const st = statSync(join(cwd, path), { throwIfNoEntry: false });
    return st ? [st.ino, st.ctimeMs] : null;
  }).join("|");
}

export function createDeployTypecheck(opts: {
  run?: typeof typecheckWorktree;
  tsc?: string;
  timeoutMs?: number;
} = {}): DeployTypecheck {
  const run = opts.run ?? typecheckWorktree;
  // 宿主自己的 tsc：从本文件所在的槽位解析，不从会话 worktree 里找
  let tsc = opts.tsc;
  if (!tsc) { try { tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc"); } catch { /* 找不到就不检查 */ } }
  type Entry = { result: Promise<TypecheckResult | undefined>; pending: boolean; expires: number };
  const cache = new Map<string, Entry>();
  const execute = async (cwd: string) => {
    try { return await run({ cwd, tsc: tsc!, timeoutMs: opts.timeoutMs ?? 120_000, maxErrors: SCAN_ERRORS }); }
    catch { return undefined; }
  };
  const check: DeployTypecheck = async ({ sessionId, worktree, changed, base, tree, snapshot, progress }) => {
    if (!tsc || !changed.some(affectsTypes)) return;
    // 只有后台任务提供 snapshot。登记使用最终提交的树，提交说明和时间不影响复用。
    const content = snapshot ? await snapshot() : tree;
    const deps = dependencies(worktree);
    const key = JSON.stringify([sessionId, worktree, base, content, deps]);
    const hit = base && content ? cache.get(key) : undefined;
    if (hit && hit.expires > Date.now()) {
      if (hit.pending) progress?.("joining");
      const result = await hit.result;
      if (result && dependencies(worktree) === deps) return blockingErrors(result, changed);
    }
    if (!snapshot) {
      progress?.("checking");
      const result = await execute(worktree);
      return result && blockingErrors(result, changed);
    }
    if (!base || !content) return;
    for (const [k, entry] of cache) if (entry.expires <= Date.now()) cache.delete(k);
    if (cache.size >= 32) cache.delete(cache.keys().next().value!);
    const result = execute(worktree).then(async r => {
      if (!r || r.ok === null || (r.ok && r.skipped) || await snapshot() !== content || dependencies(worktree) !== deps) return;
      return r;
    }).catch(() => undefined);
    const entry = { result, pending: true, expires: Date.now() + 30 * 60_000 };
    cache.set(key, entry);
    const checked = await result;
    entry.pending = false;
    if (!checked && cache.get(key) === entry) cache.delete(key);
  };
  check.warm = async input => { await check(input); };
  return check;
}

/** 给人看的一句话 */
export const typecheckSummary = (b: TypecheckBlock): string =>
  `类型检查没过（${b.total} 处，${b.files.slice(0, 3).join("、")}${b.files.length > 3 ? ` 等 ${b.files.length} 个文件` : ""}）`;
