#!/usr/bin/env node
// 设计 harness 变更日志的部署判定与文案（部署门禁与会话页请求部署共用这一个入口）：
// 判定规则和设计域路径集合全部来自 design-changelog.mjs 的 WATCHED / checkChangelog，这里只负责按候选文件快滤、
// 把未覆盖路径标上命中规则名，并生成两边逐字一致的单行失败文案。
//
//   node scripts/check-design-changelog.mjs [--cwd <仓库>] [--base <ref>] [--head <ref>] [--working-tree <目录>] [--json]
// 未覆盖 / 记录不合规退出 1，通过或跳过退出 0；默认对比基线 main。
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANGELOG, FRAGMENTS_DIR, TOKENS_FILE, WATCHED, checkChangelog } from './design-changelog.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WATCHED_SET = new Set(WATCHED);

/** 规范性文件的命中规则名（只用于展示为什么被拦，不改变 WATCHED 路径集合与判定条件） */
export const DESIGN_PATH_RULES = [
  { name: 'styles-tokens', match: (file) => file === TOKENS_FILE },
  { name: 'design-token-map', match: (file) => file.startsWith('apps/web/.design/') },
  { name: 'ui-design-refinement-skill', match: (file) => file.startsWith('skills/platform/ui-design-refinement/') },
  { name: 'design-components', match: (file) => file.startsWith('docs/design/components/') },
  { name: 'design-patterns', match: (file) => file.startsWith('docs/design/patterns/') },
  { name: 'design-docs', match: (file) => file.startsWith('docs/design/') },
  { name: 'self-heal-ui-rulings', match: (file) => file === 'docs/requirements/self-heal/ui-rulings.md' },
  { name: 'screenshot-policy', match: (file) => file === 'packages/pi-runtime/src/screenshot-policy.mjs' },
  { name: 'design-runtime', match: (file) => file.startsWith('packages/runtime-sessions/src/') },
  { name: 'design-scripts', match: (file) => file.startsWith('scripts/') },
];

/** 规范性路径命中的规则名；不在 WATCHED 里返回空串。 */
export function designRuleName(file) {
  if (!WATCHED_SET.has(file)) return '';
  return DESIGN_PATH_RULES.find((rule) => rule.match(file))?.name ?? 'design-watched';
}

/** 一组候选文件里命中的规则名（按 WATCHED 顺序去重） */
export function designRulesFor(files) {
  const names = new Set();
  for (const file of files ?? []) {
    const name = designRuleName(file);
    if (name) names.add(name);
  }
  return [...names];
}

const baselineLabel = (base, fallbackSha) => {
  const sha = /^[0-9a-f]{7,40}$/i.test(String(base ?? '')) ? base : fallbackSha;
  return `main（${String(sha ?? '').slice(0, 7)}）`;
};

/**
 * @param {{cwd?:string, base?:string, head?:string, workingTree?:string, files?:string[]}} [opts]
 * @returns {{status:'ok'|'missing'|'version'|'skipped', blocked:boolean, skipped?:boolean, message:string,
 *   paths:{path:string, rule:string}[], rules:string[], missing:string[], changed:string[], added:number,
 *   base:string|null, version:string|null, baseVersion:string|null, versionProblem:string}}
 */
export function evaluateDesignChangelog({ cwd = root, base = 'main', head, workingTree, files } = {}) {
  const empty = { paths: [], rules: [], missing: [], changed: [], added: 0, base: null, version: null, baseVersion: null, versionProblem: '' };
  if (Array.isArray(files) && !files.some((file) => WATCHED_SET.has(file))) {
    return { ...empty, status: 'skipped', blocked: false, skipped: true, message: '设计变更日志：这次改动没有碰到规范性文件，跳过。' };
  }
  let result;
  try {
    result = checkChangelog({ cwd, base, head, workingTree });
  } catch (error) {
    return { ...empty, status: 'skipped', blocked: false, skipped: true, message: `设计变更日志：检查没跑成，跳过（${error?.message ?? error}）。` };
  }
  if (result.status === 'skipped') {
    return { ...empty, status: 'skipped', blocked: false, skipped: true, message: '设计变更日志：找不到对比基线，跳过。' };
  }
  if (result.status === 'ok') {
    return {
      ...result, blocked: false, paths: [], rules: [],
      message: `设计变更日志：通过（当前版本 ${result.version ?? '未编号'}，监控文件改动 ${result.changed.length} 个，新增日志 ${result.added} 条）。`,
    };
  }
  const label = baselineLabel(base, result.base);
  if (result.status === 'version') {
    return {
      ...result, blocked: true, paths: [], rules: [],
      message: `设计 harness 变更日志的记录不合规：${result.versionProblem}。推荐改成片段写法：在 ${FRAGMENTS_DIR}/ 下新建一个 .md，第一行「## YYYY-MM-DD · 标题」，不写版本号，用「- 级别：补丁 / 小版本 / 大版本」说明（上线时自动编号，不用再为了高于 ${label} 上的版本顺延），提交后再请求部署`,
    };
  }
  const paths = result.missing.map((path) => ({ path, rule: designRuleName(path) }));
  const rules = [...new Set(paths.map((p) => p.rule).filter(Boolean))];
  const listed = paths.map((p) => `${p.path}（命中规则：${p.rule}）`).join('、');
  return {
    ...result, blocked: true, paths, rules,
    message: `设计 harness 变更日志缺记录：以下规范性文件相对 ${label} 有改动，但没有新增记录覆盖它们：${listed}。在 ${FRAGMENTS_DIR}/ 下新建一个 .md（一条改动一个文件）：第一行「## YYYY-MM-DD · 标题」，再写「- 级别：补丁 / 小版本 / 大版本」「- 文件：」（用反引号列出这些路径）「- 为什么：」「- 依据：」；不写版本号、不改 ${CHANGELOG}，上线时自动编号合并。提交后再请求部署`,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const opt = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const filesOpt = opt('--files');
  const result = evaluateDesignChangelog({
    ...(opt('--cwd') ? { cwd: opt('--cwd') } : {}),
    ...(opt('--base') ? { base: opt('--base') } : {}),
    ...(opt('--head') ? { head: opt('--head') } : {}),
    ...(opt('--working-tree') ? { workingTree: opt('--working-tree') } : {}),
    ...(filesOpt ? { files: filesOpt.split(',').map((f) => f.trim()).filter(Boolean) } : {}),
  });
  if (process.argv.includes('--json')) console.log(JSON.stringify(result));
  else if (result.blocked) console.error(result.message);
  else console.log(result.message);
  process.exit(result.blocked ? 1 : 0);
}
