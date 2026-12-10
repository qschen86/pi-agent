// 公开发行的设计资产检查：随公开源码包发布，供候选构建（verify-release-integrity.mjs）在 CI 里对「真实发布的源码包」检查；
// 维护者工具 scripts/lib/design-release.mjs 也从这里取规则，保持单一来源。
// 失败策略（2026-12-09 用户确认）：必要资产缺失、私有资产漏出 → 拦；网络 / 依赖暂时不可用导致没验证成 → 只提醒，并如实写进证据。
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const RELEASE_POLICY = 'v1';

/**
 * 干净安装里必须存在的设计资产：装完还能解析合同、还能规划检查目标、界面侧还能判断治理状态。
 * 规范（skills/…）、审计文档（docs/design）、各应用 .design/ 合同与 revision 存储都不该进公开包——
 * 它们是私有资产；公开版没有它们时，运行时要明确说「未启用」，而不是静默当没这回事。
 */
export const REQUIRED_IN_PUBLIC = [
  'packages/runtime-sessions/src/design-contract.ts',
  'packages/runtime-sessions/src/design-context.ts',
  'packages/runtime-sessions/src/design-polish.ts',
  'apps/web/src/design-polish-checker.ts',
  'apps/web/src/design-drift-checker.ts',
  'apps/web/src/design-harness.ts',
  'apps/web/public/design-harness.js',
  'apps/web/public/design-harness.css',
  'scripts/design-polish-targets.mjs',
];

/** 不该出现在公开包里的东西：私有规范与合同、审计文档、revision/证据工具链、公开包里没有的宿主脚本依赖。 */
export const FORBIDDEN_IN_PUBLIC = [
  { pattern: /^docs\/design\//, why: '设计审计与演进记录属于维护者文档' },
  { pattern: /^skills\/platform\/ui-design-refinement\//, why: '规范与规则库是私有资产，公开版不带' },
  { pattern: /(?:^|\/)\.design\//, why: '应用设计合同与基线是私有资产' },
  { pattern: /^data\//, why: '宿主数据目录不进发行包' },
  { pattern: /^scripts\/design-(?:revisions|md|evidence|baseline|release)\.mjs$/, why: '合同解析、证据台账与发行检查工具只在宿主侧安装' },
  { pattern: /^scripts\/lib\/design-(?:revisions|md|evidence|baseline|release)\.mjs$/, why: '合同解析、证据台账与发行检查工具只在宿主侧安装' },
  { pattern: /(?:^|\/)ui-refinement\/design-revisions\//, why: 'revision 存储属于宿主受控目录' },
];

/** 资产完整性：该在的都在、不该在的都没在。 */
export function inspectPublicAssets({ files }) {
  const present = new Set(files);
  const missing = REQUIRED_IN_PUBLIC.filter((f) => !present.has(f));
  const leaked = [];
  for (const file of files) { const hit = FORBIDDEN_IN_PUBLIC.find((rule) => rule.pattern.test(file)); if (hit) leaked.push({ file, why: hit.why }); }
  const status = missing.length || leaked.length ? 'failed' : 'ok';
  return {
    status,
    policy: RELEASE_POLICY,
    total: files.length,
    missing,
    leaked,
    detail: status === 'ok'
      ? `公开包 ${files.length} 个文件：设计必要资产齐全，私有资产没有漏进来`
      : [!missing.length ? null : `缺 ${missing.length} 个必要资产（${missing.slice(0, 3).join('、')}）`, !leaked.length ? null : `漏出 ${leaked.length} 个私有资产（${[...new Set(leaked.map((l) => l.why))].slice(0, 2).join('；')}）`].filter(Boolean).join('；'),
  };
}

/** 解开后的源码目录里的文件清单（相对路径、正斜杠；不进 node_modules / .git）。 */
export function listTreeFiles(dir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path); else out.push(path);
    }
  };
  walk('');
  return out.sort();
}

/** design-contract.ts 必须导出的合同解析入口。 */
export const CONTRACT_ENTRYPOINTS = ['readDesignRegistry', 'collectDesignChanges'];

/** 装完的树里能不能解析设计合同与检查目标规划（node 24 直接跑 .ts，不用额外构建）。 */
export function smokeDesignModules(dir, { node = process.execPath } = {}) {
  const script = `
const out = {};
for (const [key, path] of [['contract', './packages/runtime-sessions/src/design-contract.ts'], ['targets', './scripts/design-polish-targets.mjs']]) {
  try { const m = await import(path); out[key] = Object.keys(m); } catch (e) { out[key] = { error: String(e.message).slice(0, 200) }; }
}
console.log(JSON.stringify(out));
`;
  try {
    const raw = execFileSync(node, ['--input-type=module', '-e', script], { cwd: dir, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const parsed = JSON.parse(raw.trim().split('\n').pop());
    const broken = Object.entries(parsed).filter(([, v]) => !Array.isArray(v));
    if (broken.length) return { status: 'failed', detail: `${broken.map(([k, v]) => `${k} 导入失败：${v.error}`).join('；')}` };
    // 合同解析的真实入口：读注册表 + 按注册表归类改动（v2.4.2 曾写成不存在的 resolveDesignContract，真实代码必挂）
    const lacking = CONTRACT_ENTRYPOINTS.filter((name) => !parsed.contract.includes(name));
    if (lacking.length) return { status: 'failed', detail: `design-contract 装上了但没有 ${lacking.join('、')}：合同解析入口不对` };
    if (!parsed.targets.includes('planPolishTargets')) return { status: 'failed', detail: 'design-polish-targets 装上了但没有 planPolishTargets' };
    return { status: 'ok', detail: '干净安装后设计合同与目标规划都可用' };
  } catch (e) {
    return { status: 'unavailable', detail: `冒烟跑不起来：${String(e.stderr ?? e.message).trim().split('\n').slice(0, 2).join(' / ')}` };
  }
}

/**
 * 公开包里的设计资产必须「必然不可用」：design-harness 面板列出的私有路径在包里一个都不该有，
 * 变更日志与它的解析脚本也不该有。这样面板只能如实报不可用，不可能装作有——审计 A23 的具体检查点。
 * 这里只看装完的树里的文件事实，不跑应用（公开包是生产依赖，没有 tsx 之类的开发工具）。
 */
export function honestUnavailableCheck(dir) {
  const harness = join(dir, 'apps/web/src/design-harness.ts');
  if (!existsSync(harness)) return { status: 'failed', detail: '装完的树里没有 apps/web/src/design-harness.ts：设计资产面板整个不见了' };
  const listed = [...readFileSync(harness, 'utf8').matchAll(/\[\s*["'][^"']+["']\s*,\s*["']([^"']+)["']\s*\]/g)].map((m) => m[1]);
  // 面板列表里混着公开文件（主样式表、后台 UI 评审等），它们在公开包里如实显示「可用」是对的；
  // 只有按公开包规则属于私有的那些才必须不在（v0.1.16 曾因把整张列表都当私有而每次必挂）。
  const privateListed = listed.filter((rel) => FORBIDDEN_IN_PUBLIC.some((rule) => rule.pattern.test(rel)));
  const present = privateListed.filter((rel) => existsSync(join(dir, rel)));
  const changelog = existsSync(join(dir, 'docs/design/CHANGELOG.md'));
  const parser = existsSync(join(dir, 'scripts/design-changelog.mjs'));
  if (present.length) return { status: 'failed', detail: `公开包里带了 ${present.length} 个私有设计文件（${present.slice(0, 3).join('、')}），面板会当成可用` };
  if (changelog || parser) return { status: 'failed', detail: `公开包里带了设计变更日志${changelog ? '（docs/design/CHANGELOG.md）' : ''}${parser ? '（scripts/design-changelog.mjs）' : ''}` };
  return { status: 'ok', detail: `设计资产如实不可用：面板列的 ${privateListed.length} 个私有文件与变更日志都不在公开包里` };
}

/**
 * 候选构建用：对解开的发布源码包做设计资产检查。
 *   stage 'assets'    只看文件清单（装依赖之前）：缺 / 漏 → block
 *   stage 'installed' 依赖装好之后：冒烟 + 如实不可用；failed → block，unavailable → warn（不拦，写进证据）
 * 返回 { decision: 'pass' | 'warn' | 'block', status, detail, ... }。
 */
export function checkReleaseDesign(dir, { stage = 'assets', node } = {}) {
  if (stage === 'assets') {
    const assets = inspectPublicAssets({ files: listTreeFiles(dir) });
    return { stage, decision: assets.status === 'ok' ? 'pass' : 'block', ...assets };
  }
  const smoke = smokeDesignModules(dir, node ? { node } : {});
  if (smoke.status !== 'ok') return { stage, policy: RELEASE_POLICY, decision: smoke.status === 'failed' ? 'block' : 'warn', status: smoke.status, detail: smoke.detail };
  const honest = honestUnavailableCheck(dir);
  return { stage, policy: RELEASE_POLICY, decision: honest.status === 'ok' ? 'pass' : 'block', status: honest.status, detail: honest.detail };
}
