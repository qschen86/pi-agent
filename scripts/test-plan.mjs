// Host-owned, layered test selection: app/manifest boundaries first, representative shell checks for shared assets, full regression for global config & nightly.
export const SMOKE_TESTS = [
  'apps/web/test/auth-401-diagnostics.test.ts',
  'apps/web/test/v37-cache-access.test.ts',
  'apps/web/test/startup-gate.test.ts',
  'apps/web/test/graceful-shutdown.test.ts',
  'apps/web/test/deployment-gate.test.ts',
  'apps/web/test/deployment-inbox.test.ts',
  'apps/web/test/session-deploy-isolation.test.ts',
  'apps/web/test/static-cache.test.ts',
  'apps/web/test/v27-assets.test.ts',
];
export const SMOKE_NODE_TESTS = ['gui-service', 'web-supervisor', 'web-proxy', 'deploy-recovery', 'control-lifecycle', 'install-web-supervisor'].map(n => `scripts/test/${n}.test.mjs`);

// 排队预检与正式选测共用触发条件。完整回归和脚本变更仍选中所有控制器测试。
const design = 'scripts/test/design-ratchet.test.mjs', i18nLint = 'scripts/test/i18n-ratchet.test.mjs';
const contrast = 'scripts/test/design-contrast.test.mjs', browserTimeout = 'scripts/test/browser-timeout-lint.test.mjs';
export const STATIC_CHECKS = [design, i18nLint, contrast, browserTimeout];
export function staticChecksFor(files) {
  const css = files.some(f => /^apps\/(?!.*\/\.design\/).+\.css$/.test(f) || /^apps\/[^/]+\/\.design\/ratchet-baseline\.json$/.test(f));
  const js = files.some(f => /^apps\/web\/public\/[^/]+\.js$/.test(f));
  const i18n = js || files.some(f => f === 'apps/web/public/index.html' || /^apps\/web\/\.i18n\//.test(f));
  const tests = files.some(f => /^(apps\/[^/]+\/test\/|packages\/[^/]+\/test\/|tests\/)/.test(f));
  return [(css || js) && design, i18n && i18nLint, css && contrast, tests && browserTimeout].filter(Boolean);
}

// 合成验证包含动态导入的开源扫描器和运行时代理。相关改动须追加验证，保留原有选测。
const securityProbe = 'apps/web/test/harness-scorecard.test.ts';
function touchesSecurity(file) {
  return file === 'apps/web/public/security-harness.js'
    || /^scripts\/(public-release\/|build-homebrew-release\.mjs$)/.test(file)
    || /^packages\/(privacy-guard|model-port)\/src\//.test(file)
    || /^packages\/(runtime-sessions\/src\/(manager|pi|privacy-proxy-health)|adapter-pi\/src\/pi-runtime-env|pi-runtime\/src\/(pi-boundary|supervisor|connection))\.ts$/.test(file)
    || /^apps\/web\/src\/(harness-scorecard\/|(?:open-source-release|security-harness|update-review)\.ts$)/.test(file)
    || /^(scripts\/lib\/public-(export|transform|source-scripts)|apps\/homebrew\/src\/release-safety)\.mjs$/.test(file);
}

// 跨 Runtime 的行为契约不能靠静态 import 推导。只做加法，原有分组与依赖图仍照常运行。
const hostContract = 'packages/runtime-sessions/test/platform-contract.test.ts';
const turnContract = 'apps/web/test/runtime-message-nav-browser.test.ts';
const approvalContract = 'apps/web/test/runtime-approval-layout-browser.test.ts';
const deployContract = 'apps/web/test/deploy-queue.test.ts';
export const RUNTIME_DRIVER_SUITES = {
  codex: ['drivers'], pi: ['pi-driver'], antigravity: ['antigravity', 'antigravity-continuation'], qodercn: ['qodercn']
};
const driverContracts = Object.values(RUNTIME_DRIVER_SUITES).flat()
  .map(name => `packages/runtime-sessions/test/${name}.test.ts`);
const permissionContract = 'packages/runtime-sessions/test/pi-default-permissions.test.ts';
const allRuntimeContracts = [hostContract, turnContract, approvalContract, permissionContract, deployContract, ...driverContracts];
function runtimeContracts(file) {
  if (/^apps\/web\/public\/runtime(?:-detail|-chat|-compare-page)?\.js$/.test(file)) return [hostContract, turnContract, approvalContract];
  if (/^apps\/web\/src\/(deploy-turn|deploy-queue|deploy-code-changes|quick-reply-deploy)\.ts$/.test(file)) return [hostContract, deployContract];
  if (file === 'apps/web/src/runtime-routes.ts') return [hostContract, turnContract, approvalContract, deployContract];
  const name = /^packages\/runtime-sessions\/src\/([^/]+)\.ts$/.exec(file)?.[1];
  if (!name) return [];
  if (/^(manager|types|driver|platform-capabilities)$/.test(name)) return allRuntimeContracts;
  if (Object.keys(RUNTIME_DRIVER_SUITES).some(kind => name === kind || name.startsWith(kind + '-'))) return [hostContract, deployContract, ...driverContracts];
  if (/^(permissions|access-policy|capability-access|questions)$/.test(name)) return [hostContract, approvalContract, permissionContract, ...driverContracts];
  if (/^(message-origin|turn-presentation|turn-gates)$/.test(name)) return [hostContract, turnContract];
  return [];
}

// 删除前端静态资源时额外保留的静态资源/发布检查
const DELETED_ASSET_TESTS = /^apps\/web\/test\/(static-[^/]*|v27-assets|memory-architecture-page|app-manifest[^/]*)\.test\.ts$/;

// 平台壳共享前端资源（styles.css / app.js / navigation.js / index.html 结构变动等）的代表性浏览器回归集：
// 覆盖启动与首帧、顶栏/底栏导航与滑动、浅色/夜间、320px/390px 窄屏与键盘、会话详情/输入框、待办、产物、设置、弹层与 Toast；长尾页面交由夜间 --full 兜底。
export const SHELL_REPRESENTATIVE_TESTS = [
  'apps/web/test/startup-browser.test.ts',
  'apps/web/test/pwa-shell-browser.test.ts',
  'apps/web/test/connection-status-browser.test.ts',
  'apps/web/test/unified-page-header-browser.test.ts',
  'apps/web/test/mobile-primary-navigation.test.ts',
  'apps/web/test/v27-navigation.test.ts',
  'apps/web/test/v35-navigation-browser.test.ts',
  'apps/web/test/tab-swipe-browser.test.ts',
  'apps/web/test/app-swipe-browser.test.ts',
  'apps/web/test/app-switches-browser.test.ts',
  'apps/web/test/seg-indicator-browser.test.ts',
  'apps/web/test/toast-stack-browser.test.ts',
  'apps/web/test/overlay-history-browser.test.ts',
  'apps/web/test/orientation-browser.test.ts',
  'apps/web/test/mobile-keyboard-browser.test.ts',
  'apps/web/test/runtime-mobile-detail.test.ts',
  'apps/web/test/runtime-mobile-list.test.ts',
  'apps/web/test/runtime-new-mobile-controls.test.ts',
  'apps/web/test/runtime-chat-browser.test.ts',
  'apps/web/test/runtime-composer-icons-browser.test.ts',
  'apps/web/test/runtime-composer-stable-tools-browser.test.ts',
  'apps/web/test/runtime-detail-header-browser.test.ts',
  'apps/web/test/notes-mobile-browser.test.ts',
  'apps/web/test/notes-browser.test.ts',
  'apps/web/test/artifact-home-browser.test.ts',
  'apps/web/test/artifact-group-nav-layout-browser.test.ts',
  'apps/web/test/settings-header-browser.test.ts',
  'apps/web/test/settings-switch-browser.test.ts',
];

// 小改动快车道（docs/requirements/small-change-fast-lane）：固定冒烟 = 关键检查 + 6 个短耗时的平台壳浏览器测试
// （启动、页头、底栏导航、会话列表 / 详情页头、键盘弹起）。长耗时的平台壳代表集留给正常门禁和夜间回归。
export const FAST_LANE_SMOKE_TESTS = [
  ...SMOKE_TESTS,
  'apps/web/test/startup-browser.test.ts',
  'apps/web/test/unified-page-header-browser.test.ts',
  'apps/web/test/mobile-primary-navigation.test.ts',
  'apps/web/test/runtime-mobile-list.test.ts',
  'apps/web/test/runtime-detail-header-browser.test.ts',
  'apps/web/test/mobile-keyboard-browser.test.ts',
];
const FAST_LANE_DOC = /^(docs\/(?!models\/).*|[^/]+\.md|apps\/[^/]+\/\.design\/[^/]+\.md)$/;
const FAST_LANE_MEDIA = /^(apps\/web\/public\/.*\.(png|jpe?g|webp|svg|ico|woff2?)|apps\/web\/public\/logos\/NOTICE\.md|\.shots\/[^/]+\.(png|jpe?g|webp))$/i;
const FAST_LANE_TEST = /^(apps\/[^/]+\/test\/|packages\/[^/]+\/test\/|tests\/).+\.test\.ts$/;
const FAST_LANE_CSS = /^apps\/(?!.*\/\.design\/).+\.css$/;
// 三期：前端页面脚本（平台 apps/web/public/*.js、小应用 apps/<名>/js/*.js）按夜里记录的「执行过改动函数的测试」选测。
const FAST_LANE_JS = /^apps\/(web\/public\/[^/]+|[^/]+\/js\/[^/]+)\.js$/;
// 不参与：Service Worker、多语言词表（几乎都是顶层数据）、第三方库。
const FAST_LANE_JS_EXCLUDED = /(^|\/)(sw|i18n[^/]*)\.js$|\/vendor\//;
/** 前端 JS 快车道最多选这么多测试文件（不含固定冒烟），再多就不算小改动。 */
export const FAST_LANE_JS_MAX_TESTS = 40;
// 每条否决都带 kind（分类），周报按它归档；分类名见 scripts/fast-lane-report.mjs 的 VETO_LABELS。

/**
 * 只看文件名的粗分档（守候进程排队用，不读内容、不建依赖图）：改动文件全是样式 / 入口页 / 文档 / 测试 / 静态媒体，
 * 且没动设计 token 来源。入口页是不是只改了版本号、样式名对不对得上测试，留给门禁里的 classifyFastLane 定。
 */
export function lowRiskFiles(files) {
  const list = [...new Set(files)];
  return list.length > 0 && list.every(f => !/\/\.design\/design-tokens\.css$/.test(f) && (FAST_LANE_DOC.test(f) || FAST_LANE_MEDIA.test(f)
    || f === 'apps/web/public/index.html' || FAST_LANE_TEST.test(f) || FAST_LANE_CSS.test(f)));
}

/**
 * 风险分档：这次改动是不是「最坏只是看起来不对」的低风险改动（纯样式 / 只改版本号的入口页 / 文档 / 测试 / 静态媒体）。
 * 是就给出快车道计划（改动的测试 + 命中改动样式名的测试 + 快车道冒烟；控制器检查沿用正常计划里的那几个），
 * 否则 eligible = false，veto 里写明每个否决原因。一票否决的从严规则见需求文档「低风险怎么认」。
 * normal：同一份改动的正常计划（selectTests 的结果），用来沿用控制器检查和完整回归判断。
 */
/**
 * 样式选测的理由：改了几条规则、多少测试来自夜里的实际记录、多少来自样式名搜索（二期）。
 * 例：「改了 2 条规则（2 条有记录）：实际记录 3 个 + 样式名搜索 1 个，共 4 个测试」。
 */
export function cssSource(css, tests, inPlan = () => true) {
  const recorded = (css.recorded ?? []).filter(inPlan), searched = (css.searched ?? css.tests ?? []).filter(inPlan);
  const onlySearched = searched.filter(f => !recorded.includes(f));
  if (!css.index) return `${css.tokens.length} 个样式名涉及 ${tests.length} 个测试（样式名搜索；没有可用的实际记录）`;
  return `改了 ${css.rules} 条规则（${css.recordedRules} 条有记录）：实际记录 ${recorded.length} 个 + 样式名搜索 ${onlySearched.length} 个，共 ${tests.length} 个测试`;
}

export function classifyFastLane({ files, inventory, versionOnlyIndex = false, deletedFiles = [], cssImpact = null, jsImpact = null, normal, env = {} }) {
  const veto = [], hits = new Set(), jsHits = new Set(), reasons = [];
  const vitest = new Set(inventory.filter(f => FAST_LANE_TEST.test(f)));
  const deleted = new Set(deletedFiles);
  if (env.PI_AGENT_FAST_LANE === '0') veto.push({ file: '*', kind: 'off', why: '快车道已关闭（PI_AGENT_FAST_LANE=0）' });
  if (env.PI_AGENT_TEST_MODE === 'full') veto.push({ file: '*', kind: 'full', why: '要求完整回归（PI_AGENT_TEST_MODE=full）' });
  if (!normal || normal.mode !== 'scoped') veto.push({ file: '*', kind: 'normal-full', why: '正常计划是完整回归' });
  for (const file of [...new Set(files)].sort()) {
    if (deleted.has(file) && !FAST_LANE_DOC.test(file)) { veto.push({ file, kind: 'deleted', why: '删除或改名了文件' }); continue; }
    if (FAST_LANE_DOC.test(file)) { reasons.push({ file, rule: '文档 / 设计记录' }); continue; }
    if (FAST_LANE_MEDIA.test(file)) { reasons.push({ file, rule: '静态媒体' }); continue; }
    if (file === 'apps/web/public/index.html') {
      if (versionOnlyIndex) reasons.push({ file, rule: '入口页只改资源版本号' });
      else veto.push({ file, kind: 'index-html', why: '入口页改了结构' });
      continue;
    }
    if (FAST_LANE_TEST.test(file)) {
      if (vitest.has(file)) { hits.add(file); reasons.push({ file, rule: '直接变更的测试文件' }); }
      else veto.push({ file, kind: 'test-missing', why: '测试文件不在清单里' });
      continue;
    }
    if (/\/\.design\/design-tokens\.css$/.test(file)) { veto.push({ file, kind: 'design-token', why: '设计 token 来源（会继承到多个应用）' }); continue; }
    if (FAST_LANE_CSS.test(file)) {
      const css = cssImpact?.(file) ?? null;
      if (!css) { veto.push({ file, kind: 'css-unclear', why: '样式改动影响面说不清（:root / 元素选择器 / @font-face / 新文件）' }); continue; }
      const tests = css.tests.filter(f => vitest.has(f));
      if (!tests.length) { veto.push({ file, kind: 'css-unmatched', why: `改动的样式名（${css.tokens.slice(0, 5).join('、')}）没对上任何测试` }); continue; }
      tests.forEach(f => hits.add(f));
      reasons.push({ file, rule: `样式：${cssSource(css, tests, f => vitest.has(f))}` });
      continue;
    }
    if (FAST_LANE_JS.test(file)) {
      if (FAST_LANE_JS_EXCLUDED.test(file)) { veto.push({ file, kind: 'js-excluded', why: '不参与快车道的脚本（sw.js / 词表 / 第三方库）' }); continue; }
      if (env.PI_AGENT_FAST_LANE_JS === '0') { veto.push({ file, kind: 'js-off', why: '前端 JS 快车道已关闭（PI_AGENT_FAST_LANE_JS=0）' }); continue; }
      let js;
      try { js = jsImpact?.(file) ?? { ok: false, kind: 'js-unrecorded', why: '没有可用的执行记录' }; } catch (e) { js = { ok: false, kind: 'js-failed', why: `影响面分析出错：${e.message}` }; }
      if (!js.ok) { veto.push({ file, kind: js.kind, why: js.why }); continue; }
      const contracts = runtimeContracts(file);
      const tests = [...new Set([...js.tests, ...contracts, ...(touchesSecurity(file) ? [securityProbe] : [])])].filter(f => vitest.has(f));
      if (contracts.length) reasons.push({ file, rule: '快车道保留跨 Runtime 平台契约' });
      tests.forEach(f => { jsHits.add(f); hits.add(f); });
      const recorded = js.recorded.filter(f => vitest.has(f)).length;
      reasons.push({ file, rule: `前端脚本：改了 ${js.functions.length} 个函数（${js.functions.slice(0, 3).join('、')}${js.functions.length > 3 ? ' 等' : ''}）：实际记录 ${recorded} 个 + 直接加载 ${tests.length - recorded} 个测试` });
      continue;
    }
    veto.push({ file, kind: 'code', why: '改了代码或配置' });
  }
  if (jsHits.size > FAST_LANE_JS_MAX_TESTS) veto.push({ file: '*', kind: 'js-too-many', why: `前端脚本改动牵连 ${jsHits.size} 个测试文件（上限 ${FAST_LANE_JS_MAX_TESTS}）` });
  if (veto.length) return { eligible: false, veto };
  const smoke = FAST_LANE_SMOKE_TESTS.filter(f => vitest.has(f));
  const tests = [...new Set([...hits, ...smoke])].sort();
  reasons.push({ file: '*', rule: `快车道：命中 ${hits.size} 个 + 固定冒烟 ${smoke.length} 个，共 ${tests.length} 个测试文件；长尾由夜间完整回归兜底` });
  return { eligible: true, veto: [], plan: { ...normal, mode: 'fast', reasons, tests, nodeTests: normal.nodeTests } };
}

// 显式规则（高优先级，覆盖跨目录联动、细粒度前端子模块与门禁脚本）
const groups = [
  { source: /^(scripts\/(deploy-failure-policy|deploy-when-idle|deploy-verify-gate|gui-service|gui-control-lock|web-supervisor|web-proxy|supervisor-client)\.mjs|apps\/web\/src\/(deploy-queue|deploy-history|deployment-progress|quick-reply-deploy)\.ts)$/, rule: '部署链路与恢复', tests: /^(apps\/web\/test\/[^/]*(deploy|deployment|startup|graceful-shutdown|v28-runtime|runtime-quick-replies)[^/]*\.test\.ts|tests\/deployment\/.*\.test\.ts)$/ },
  // 门禁与选测脚本改动：固定跑全部控制器单测（nodeTests 每次必跑）+ 部署链路 + 固定关键检查，不再把全仓 500+ 用例拖进每次策略调整。
  { source: /^scripts\/(deploy-preflight|test-plan|test-graph|run-test-gate|heavy-gate-lock|flaky-quarantine|gate-differential-policy|prepare-dependencies|test-durations|test-usage)\.mjs$/,  rule: '门禁与选测脚本（全部控制器单测 + 部署链路 + 固定关键检查）', tests: /^(apps\/web\/test\/[^/]*(deploy|deployment|startup|graceful-shutdown)[^/]*\.test\.ts|tests\/deployment\/.*\.test\.ts)$/ },
  // 本地验证引擎脚本改动：固定跑全部控制器单测（含 scripts/test/verify-*.test.mjs）+ 验证/部署链路测试 + 固定关键检查，不放大到全仓 500+ 用例。
  // 夜间回归脚本由 launchd 单独运行，没有任何代码 import 它；notes.ts 只在识别自动待办时按文本提到它的文件名，
  // 依赖图沿这条名字引用经 notes.ts 扩散到上百个测试。它的影响面只有自身控制器单测（nodeTests 每次必跑）和自动待办 / 日程展示。
  { source: /^scripts\/(nightly-regression|install-nightly-regression|fast-lane-report)\.mjs$/, rule: '夜间回归脚本（全部控制器单测 + 自动待办与日程展示）', tests: /^apps\/web\/test\/(agent-calendar|platform-record-calendar|notes-calendar-browser)\.test\.ts$/ },
  { source: /^scripts\/((verify|verify-worker|install-verify-worker)\.mjs|verify\/.+\.mjs)$/, rule: '本地验证引擎脚本（全部控制器单测 + 验证与部署链路 + 固定关键检查）', tests: /^(apps\/web\/test\/[^/]*(verify|deploy|deployment|startup|graceful-shutdown)[^/]*\.test\.ts|tests\/deployment\/.*\.test\.ts)$/ },
  // 统计口径（部署耗时与设置 → 统计共用）：stats.ts 被服务端中枢 server.ts 引用，依赖图会把它当成「改了服务端」而扩成近乎完整回归；
  // 它的影响面其实只在统计、用量、部署进度和对应页面。启动与类型检查仍由固定关键检查和类型检查必跑兜底。
  { source: /^apps\/web\/(src\/stats\.ts|public\/stats\.js)$/, rule: '统计口径与统计页', tests: /^apps\/web\/test\/[^/]*(stats|usage|deploy|deployment|resource)[^/]*\.test\.ts$/ },
  // 自愈与故障诊断后端（self-heal/、diagnostics/）：由 routes.ts 挂进 server.ts、由 main.ts 动态加载，依赖图沿 server.ts 把它们扩成 125～156 个测试（近乎全部服务端测试）；
  // 近期自愈迭代频繁，两三个请求叠加预发时并集常到 300+ 个文件（实测一次预发 12.5 分钟，其中单次 327 个文件 386 秒）。
  // 真正读写这些模块的只有：直接 import 它们的测试（见 test-gate.test.mjs 里按源码核对的清单）、自愈设置页的浏览器测试，以及它们的调用方（错误统计、缓存告警、远程连接、日程、原型看图评审借用的 risk-reviewers 席位解析）的测试。
  // 能否启动、类型是否正确仍由固定关键检查（startup-gate 等）和类型检查必跑兜底；其余长尾由夜间 --full 兜底。
  { source: /^apps\/web\/src\/(self-heal|diagnostics)\//, rule: '自愈与故障诊断模块', tests: /^apps\/web\/test\/[^/]*(self-heal|selfheal|diagnostic|error-stats|cache-alerts|remote-connect|agent-calendar|network-telemetry|slow-read|ui-preview|design-preview-review|harness-scorecard|background-models)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/notes\.js$/, rule: '待办及引用、日历、路由交互', tests: /^apps\/web\/test\/[^/]*(note|calendar|route-loading|runtime-new|runtime-chat|v35-integration|v37-sync)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/(public\/(file-chips|diagram-preview|image-zoom|runtime-attachments)\.js|src\/diagram-render\.ts)$/, rule: '附件、文件与图片交互', tests: /^apps\/web\/test\/[^/]*(file|attachment|image|video|diagram|v35-integration|v37-sync-routes|runtime-chat|runtime-compose|runtime-mobile-detail|runtime-new)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/(room|room-page)\.js$/, rule: '群聊及恢复', tests: /^apps\/web\/test\/[^/]*(room|compare|v37-sync|session-restore)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/notifications\.js$/, rule: '通知与推送', tests: /^apps\/web\/test\/[^/]*(push|notification|pwa)[^/]*\.test\.ts$/ },
  // 会话子路由/子模块前端文件：细粒度匹配对应子域，避免改一个路由脚本拉入全部会话测试。
  { source: /^apps\/web\/public\/runtime-detail\.js$/, rule: '会话详情前端模块', tests: /^apps\/web\/test\/[^/]*(runtime-detail|runtime-mobile-detail|runtime-chat|runtime-composer|runtime-compose|runtime-message-nav|runtime-steps|runtime-approval|runtime-outbox|runtime-pending-send|runtime-pull-earlier|runtime-quick-repl|runtime-scheduled|runtime-session-info|runtime-session-usage|runtime-linked-note|runtime-files|runtime-image-gallery|runtime-deployment-notice|runtime-deploy|runtime-platform-skills|rt-load-earlier|session-detail|session-injection|session-memory|session-remember|message-screenshot|mobile-keyboard|composer-)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/runtime-new\.js$/, rule: '新建会话前端模块', tests: /^apps\/web\/test\/[^/]*(runtime-new|runtime-compose|runtime-create|runtime-composer|runtime-chat-drafts|runtime-mobile-webapp|mobile-keyboard)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/runtime-directory\.js$/, rule: '会话列表前端模块', tests: /^apps\/web\/test\/[^/]*(runtime-mobile-list|runtime-list|runtime-archive|runtime-swipe-archive|runtime-soft-layout|directory-feed|session-list|session-drawer|launcher-unread|widget-app-visits)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/runtime-settings\.js$/, rule: '运行时设置前端模块', tests: /^apps\/web\/test\/[^/]*(settings-runtimes|runtime-config-resources|runtime-quota|runtime-antigravity|runtime-pi-balance|runtime-auth)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/runtime-compare(-page)?\.js$/, rule: '会话对比前端模块', tests: /^apps\/web\/test\/[^/]*(compare|room)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/host-stats\.js$/, rule: '宿主机状态与统计前端模块', tests: /^apps\/web\/test\/[^/]*(host-stats|stats|resource)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/session-drawer\.js$/, rule: '会话抽屉前端模块', tests: /^apps\/web\/test\/[^/]*(session-drawer|runtime-mobile-list|runtime-list|session-list|route-tab-return)[^/]*\.test\.ts$/ },
  // 壳内局部前端资源：只测对应局部交互，不拉整套代表集。
  { source: /^apps\/web\/public\/settings\.js$/, rule: '设置页前端模块', tests: /^apps\/web\/test\/[^/]*(settings|navigation|app-switch)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/toast\.js$/, rule: 'Toast 提示模块', tests: /^apps\/web\/test\/[^/]*toast[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/(version-share|share-image-renderer)\.js$/, rule: '版本与图片分享前端模块', tests: /^apps\/web\/test\/[^/]*(version-share|artifact-shares|challenge-share|image-share)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/splash\.(css|js)$/, rule: '启动首屏模块', tests: /^apps\/web\/test\/[^/]*(startup|pwa|launch-timing|shell-degradation)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/overlay-history\.js$/, rule: '弹层历史栈模块', tests: /^apps\/web\/test\/[^/]*(overlay-history|image-zoom|file-preview|session-drawer)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/seg-indicator\.js$/, rule: '分段标签滑动指示器', tests: /^apps\/web\/test\/[^/]*(seg-indicator|tab-swipe|mobile-primary-navigation)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/orientation\.js$/, rule: '屏幕方向适配模块', tests: /^apps\/web\/test\/[^/]*(orientation|mobile-)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/keyboard\.js$/, rule: '手机键盘适配模块', tests: /^apps\/web\/test\/[^/]*(mobile-keyboard|runtime-mobile-detail|runtime-composer|runtime-new-mobile)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/app-swipe\.js$/, rule: '应用滑动切换模块', tests: /^apps\/web\/test\/[^/]*(app-swipe|tab-swipe|mobile-primary-navigation)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/telemetry\.js$/, rule: '前端遥测模块', tests: /^apps\/web\/test\/[^/]*(telemetry|slow-read|launch-timing|network-telemetry)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/nav-settings\.js$/, rule: '导航设置模块', tests: /^apps\/web\/test\/[^/]*(navigation|mobile-primary-navigation|settings-header|settings-switch|unified-page-header)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/manifest\.webmanifest$/, rule: 'PWA 清单（安装名、图标、主题色）', tests: /^apps\/web\/test\/[^/]*(pwa|static-icons|static-cache|static-worker|static-release|android-shell|v27-assets)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/public\/(pwa|sw)\.js$/, rule: 'PWA 与 Service Worker', tests: /^apps\/web\/test\/[^/]*(pwa|static-cache|static-worker|notification|shell-cache)[^/]*\.test\.ts$/ },
  // 文档模型与技能目录
  { source: /^docs\/models\//, rule: '模型配置文档（被测试读取）', tests: /^apps\/web\/test\/[^/]*(openrouter|model)[^/]*\.test\.ts$/ },
  { source: /^apps\/web\/\.design\//, allowDeletion: true, rule: '平台界面轻量风格文件与验收产物', tests: /^(packages\/runtime-sessions\/test\/ui-(report-check|design-refinement-skill)|apps\/web\/test\/(platform-skills|runtime-platform-skills)[^/]*)\.test\.ts$/ },
  { source: /^skills\/platform\/ui-design-refinement\//, rule: '界面打磨平台技能', tests: /^(packages\/runtime-sessions\/test\/(ui-|platform-skills)[^/]*|apps\/web\/test\/(platform-skills|runtime-platform-skills)[^/]*)\.test\.ts$/ },
  { source: /^skills\//, rule: '平台技能文档与配置', tests: /^(packages\/runtime-sessions\/test\/platform-skills[^/]*|apps\/web\/test\/(platform-skills|runtime-platform-skills)[^/]*)\.test\.ts$/ },
  { source: /^apps\/web\/src\/memory\/architecture\/versions\//, rule: '记忆架构图版本快照', tests: /^apps\/web\/test\/(memory-architecture-page|static-release|v27-assets)\.test\.ts$/ },
  // 独立子应用与显式跨应用联动
  { source: /^apps\/pet-math-game\//, rule: '小游戏模块', tests: /^apps\/pet-math-game\/test\/.*\.test\.ts$/ },
  { source: /^apps\/challenge-island\/(?!.*\.(ts|mjs|js)$)/, rule: '挑战岛静态资源', tests: /^(apps\/challenge-island\/test\/.*|apps\/web\/test\/(artifacts|artifact-shares|challenge-[^/]*|version-share))\.test\.ts$/ },
  { source: /^apps\/word-detective\/(?:\.design\/|styles\.css$)/, rule: '句子侦探社风格文件与样式', tests: /^(apps\/word-detective\/test\/.*|packages\/runtime-sessions\/test\/ui-design-refinement-skill)\.test\.ts$/ },
  { source: /^apps\/word-detective\//, rule: '句子侦探社（英语句子小游戏）', tests: /^apps\/word-detective\/test\/.*\.test\.ts$/ },
  { source: /^(apps\/wrong-book\/|apps\/web\/src\/wrong-book-)/, rule: '练习册（拍照识题 / 周测 / 讲解）', tests: /^(apps\/wrong-book\/test\/.*|apps\/web\/test\/wrong-book-.*)\.test\.ts$/ },
];

// 基于 apps/web/src/app-manifest.mjs 的应用 id → 对应 apps/web/test/ 功能域正则
const manifestDomainPatterns = {
  notes: /^apps\/web\/test\/[^/]*(note|calendar|lunar|route-loading|runtime-new|runtime-chat|v35-integration|v37-sync)[^/]*\.test\.ts$/,
  ledger: /^apps\/web\/test\/[^/]*ledger[^/]*\.test\.ts$/,
  communications: /^apps\/web\/test\/[^/]*communications[^/]*\.test\.ts$/,
  'open-source-release': /^apps\/web\/test\/[^/]*(open-source-release|public-export)[^/]*\.test\.ts$/,
  'web-x': /^apps\/web\/test\/[^/]*web-x[^/]*\.test\.ts$/,
  memory: /^apps\/web\/test\/[^/]*memory[^/]*\.test\.ts$/,
  resources: /^apps\/web\/test\/[^/]*(resource|stats|usage|deepseek|openrouter|billing|host-stats|deploy|deployment)[^/]*\.test\.ts$/,
  rooms: /^apps\/web\/test\/[^/]*(room|compare|v37-sync|session-restore)[^/]*\.test\.ts$/,
  artifacts: /^apps\/web\/test\/[^/]*(artifact|version-share|eval-artifact)[^/]*\.test\.ts$/,
  'runtime-extras': /^apps\/web\/test\/[^/]*(codex-reset|eval-artifact|artifact)[^/]*\.test\.ts$/,
  notifications: /^apps\/web\/test\/[^/]*(push|notification|pwa)[^/]*\.test\.ts$/,
  android: /^apps\/web\/test\/[^/]*(android|native-update|native-notification|recent-photos)[^/]*\.test\.ts$/,
  'message-tools': /^apps\/web\/test\/[^/]*(clipboard|file|attachment|image|video|diagram|doc-file|link-preview|logos|v35-integration|v37-sync-routes|runtime-chat|runtime-compose|runtime-mobile-detail|runtime-new)[^/]*\.test\.ts$/,
  'runtime-sessions': /^apps\/web\/test\/[^/]*(runtime|session|composer|rt-|mobile-keyboard|message-screenshot|quick-repl|stream-lifetime|resume-request|visible-runtime)[^/]*\.test\.ts$/,
};

// 平台壳共享前端资源（命中平台壳核心代表集 + 直接引用 + 固定冒烟）
const SHELL_SHARED_ASSETS = new Set([
  'styles.css', 'app.js', 'navigation.js', 'route-loader.js', 'theme.js', 'i18n.js', 'i18n-en.js',
  'local-first.js', 'session-persistence.js', 'session-sync.js', 'index.html',
]);

// 独立子应用目录（apps/<非 web>/）与跨应用联动测试兜底
const standaloneAppName = file => /^apps\/(?!web\/)([^/]+)\//.exec(file)?.[1] ?? null;
const standaloneCrossTests = {
  'challenge-island': /^apps\/web\/test\/(artifacts|artifact-shares|challenge-[^/]*|version-share)\.test\.ts$/,
  'wrong-book': /^apps\/web\/test\/wrong-book-.*\.test\.ts$/,
};

// 真正的全局依赖与构建/测试配置：永远触发完整回归（包含所有独立子应用）。
const sharedInputs = /^(package\.json|package-lock\.json|vitest\.(config|global-setup|setup)\.ts|tsconfig(\.base)?\.json)$/;
const alwaysFull = sharedInputs;

function resolveManifestAsset(file, manifestApps) {
  const m = /^apps\/web\/public\/([^/]+)$/.exec(file);
  if (!m) return null;
  const asset = m[1];
  if (SHELL_SHARED_ASSETS.has(asset)) return { kind: 'shell-shared', asset };
  if (!Array.isArray(manifestApps)) return null;
  const app = manifestApps.find(a => Array.isArray(a.assets) && a.assets.includes(asset));
  if (!app) return null;
  if (app.id === 'shell') return { kind: 'shell-shared', asset };
  const pattern = manifestDomainPatterns[app.id];
  return pattern ? { kind: 'domain', app, pattern } : null;
}

/** related：依赖图（scripts/test-graph.mjs）给出的「改动文件 -> 可能受影响的测试」，界定不了时返回 null。 */
export function selectTests({
  files,
  inventory,
  versionOnlyIndex = false,
  baseValid = true,
  full = false,
  related = null,
  directRefs = null,
  cssImpact = null,
  manifestApps = null,
  deletedFiles = null,
  danglingRefs = null,
}) {
  const vitest = inventory.filter(f => /^(apps\/[^/]+\/test\/|packages\/[^/]+\/test\/|tests\/).+\.test\.ts$/.test(f)).sort();
  const nodeTests = inventory.filter(f => /^scripts\/test\/.+\.test\.mjs$/.test(f)).sort();
  const contracts = new Set(files.flatMap(runtimeContracts));
  for (const file of deletedFiles ?? []) {
    if (allRuntimeContracts.includes(file)) contracts.add(file);
  }
  const selected = new Set([...SMOKE_TESTS, ...contracts]);
  if (files.some(touchesSecurity) || (deletedFiles ?? []).includes(securityProbe)) selected.add(securityProbe);
  const missing = [...selected].filter(f => !vitest.includes(f)).concat(SMOKE_NODE_TESTS.filter(f => !nodeTests.includes(f)));
  if (missing.length) throw new Error(`关键检查缺失，拒绝发布：${missing.join('、')}`);
  const deleted = new Set(deletedFiles ?? []);
  const reasons = [];
  if (selected.has(securityProbe)) reasons.push({ file: '*', rule: '追加安全合成验证（代理、工具输出、开源导出与语义审计）' });
  if (contracts.size) reasons.push({ file: '*', rule: `跨 Runtime 平台契约：追加 ${contracts.size} 个场景测试文件` });
  let mode = full || !baseValid ? 'full' : 'scoped';
  if (full) reasons.push({ file: '*', rule: '显式请求完整回归' });
  if (!baseValid) reasons.push({ file: '*', rule: '无法确认可用的基线，完整回归' });

  const addDirectRefs = file => {
    const refs = (directRefs?.([file]) ?? []).filter(f => vitest.includes(f));
    refs.forEach(f => selected.add(f));
    return refs.length;
  };

  for (const file of [...new Set(files)].sort()) {
    // docs/ 下的需求证据（txt/xml/apk/日志…）同样不被任何测试读取；唯一的例外是 docs/models/（有测试读取它，见下面的分组）。
    // AGENTS.md / CLAUDE.md 是各 Runtime 的研发入口文档（docs/requirements/development-harness），不被任何测试读取。
    // 测试目录里的 README 是测试约定说明（如 apps/web/test/README.md），不被测试执行，避免误触完整回归。
    if (/^(docs\/(?!models\/).*|README\.md|AGENTS\.md|CLAUDE\.md|LICENSE)$/.test(file) || /^(?:apps\/[^/]+\/test|packages\/[^/]+\/test|tests|scripts\/test)\/README\.md$/.test(file)) {
      reasons.push({ file, rule: '文档改动，保留固定关键检查' });
      continue;
    }
    if (file === 'apps/web/public/index.html' && versionOnlyIndex) { reasons.push({ file, rule: '仅生成资源版本号，保留静态资源检查' }); continue; }
    if (/^\.shots\/[^/]+\.(png|jpe?g|webp)$/i.test(file)) { reasons.push({ file, rule: '原型截图，保留固定关键检查' }); continue; }
    // 验收产物目录：测试只往里写截图，不读取；改动与代码行为无关。
    if (/^(artifacts|shots|designs|videos|evidence|\.acceptance|\.artifacts)\//.test(file)) { reasons.push({ file, rule: '验收产物（测试只写入不读取），保留固定关键检查' }); continue; }
    // 类型声明文件没有运行时行为：改动只可能让类型检查红，而类型检查每次都跑。
    if (/\.d\.m?ts$/.test(file)) { reasons.push({ file, rule: '类型声明（只影响类型检查，类型检查必跑），保留固定关键检查' }); continue; }
    // Android 原生工程：本门禁不编译 Kotlin、不跑 Gradle，完整回归对它没有任何检验作用（网页侧的 android-*.test.ts 只读 apps/web/src）。
    if (/^apps\/android\//.test(file)) { reasons.push({ file, rule: 'Android 原生工程（不在本门禁检验范围），保留固定关键检查' }); continue; }
    // logos/NOTICE.md 是图标的授权说明文字，没有任何代码读取它。
    if (/^apps\/web\/public\/.*\.(png|jpe?g|webp|svg|ico|woff2?)$/.test(file) || file === 'apps/web/public/logos/NOTICE.md') { reasons.push({ file, rule: '静态媒体，保留资源及授权检查' }); continue; }
    // 仓库忽略/属性规则：不进入运行时，也不被网页测试读取；读它的只有控制器单测（每次固定运行）。此前落到「未映射」而触发完整回归。
    if (/^(\.gitignore|\.gitattributes|\.editorconfig|apps\/[^/]+\/\.gitignore)$/.test(file)) { reasons.push({ file, rule: '仓库忽略规则（不影响运行行为），保留固定关键检查与全部控制器单测' }); continue; }
    if (vitest.includes(file)) { selected.add(file); reasons.push({ file, rule: '直接变更的测试文件' }); continue; }
    if (nodeTests.includes(file)) { reasons.push({ file, rule: '控制器脚本测试（每次固定运行）' }); continue; }

    if (alwaysFull.test(file)) {
      mode = 'full';
      reasons.push({ file, rule: '全局依赖或构建/测试配置，完整回归' });
      continue;
    }

    // 删掉 / 改名的测试文件（*.test.ts / *.test.mjs）：不会被别的代码 import，删了不影响其他东西；
    // 改名时新名字按「直接变更的测试文件」照跑。不再因此走完整回归（11-24 两次 ui-evolve / ui-design-stage 就是这样全量的）。
    if (deleted.has(file) && /^(apps\/[^/]+\/test\/|packages\/[^/]+\/test\/|tests\/).+\.test\.ts$|^scripts\/test\/.+\.test\.mjs$/.test(file)) {
      reasons.push({ file, rule: '测试文件被删除或改名（新名字按直接变更的测试照跑），保留固定关键检查' });
      continue;
    }
    // 删除平台运行文件时扩大回归；设计目录和独立子应用仍可按归属验证。
    const appName = standaloneAppName(file);
    const group = groups.find(g => g.source.test(file));
    if (deleted.has(file) && !appName && !group?.allowDeletion) {
      // 删掉的是前端静态资源（如下线某个页面的 page-outline.js）：整仓代码、页面、样式里都找不到对它的残留引用时，
      // 删除不可能弄坏任何东西，只需核心代表集 + 静态资源检查；有残留引用，或说不清（没有依赖图），仍然完整回归。
      if (/^apps\/web\/public\/.+\.(js|css)$/.test(file) && danglingRefs && danglingRefs([file]).length === 0) {
        const reps = [...SHELL_REPRESENTATIVE_TESTS, ...vitest.filter(f => DELETED_ASSET_TESTS.test(f))].filter(f => vitest.includes(f));
        reps.forEach(f => selected.add(f));
        reasons.push({ file, rule: `前端静态资源被删除且仓库内无残留引用（核心代表集与静态资源检查共 ${reps.length} 个，长尾由夜间回归兜底）` });
        continue;
      }
      mode = 'full';
      reasons.push({ file, rule: '平台文件被删除或重命名，完整回归' });
      continue;
    }

    const matched = group ? vitest.filter(f => group.tests.test(f)) : [];
    if (group && matched.length) {
      matched.forEach(f => selected.add(f));
      reasons.push({ file, rule: group.rule });
      continue;
    }

    // apps/web/public/<asset>：优先走 app-manifest 清单分域或平台壳核心代表集（不再全选 260+ 浏览器测试）。
    const manifestHit = resolveManifestAsset(file, manifestApps);
    if (manifestHit) {
      if (manifestHit.kind === 'domain') {
        const domainTests = vitest.filter(f => manifestHit.pattern.test(f));
        domainTests.forEach(f => selected.add(f));
        if (domainTests.length) {
          reasons.push({ file, rule: `应用清单分域（${manifestHit.app.name || manifestHit.app.id}）：${domainTests.length} 个域测试` });
          continue;
        }
      } else {
        const reps = SHELL_REPRESENTATIVE_TESTS.filter(f => vitest.includes(f));
        reps.forEach(f => selected.add(f));
        // 样式表：上百个浏览器测试都把整份 styles.css 加载进页面，按「直接引用」会全部选中（实测 127 个），
        // 和改了哪条规则无关。能说清改了哪些选择器时，只加用到这些类名的测试；说不清就照旧按直接引用。
        const css = /\.css$/.test(file) ? cssImpact?.(file) ?? null : null;
        if (css) {
          const hit = css.tests.filter(f => vitest.includes(f));
          hit.forEach(f => selected.add(f));
          reasons.push({ file, rule: `平台壳样式（核心代表集 ${reps.length} 个，${cssSource(css, hit, f => vitest.includes(f))}，长尾由夜间回归兜底）` });
          continue;
        }
        const extra = addDirectRefs(file);
        if (reps.length || extra) {
          reasons.push({ file, rule: `平台壳共享资源（核心代表集 ${reps.length} 个，直接引用 ${extra} 个，长尾由夜间回归兜底）` });
          continue;
        }
      }
    }

    // 依赖图精确推断
    const graph = related?.([file]) ?? null;
    if (graph) {
      graph.forEach(f => { if (vitest.includes(f)) selected.add(f); });
      reasons.push({ file, rule: `依赖图：${graph.length} 个相关测试` });
      continue;
    }

    // 目录归属兜底：独立子应用（apps/<非 web>/**）推断失败时，只扩大到所属子应用 + 声明的跨应用联动测试，绝不扩成全仓。
    if (appName) {
      const ownTests = vitest.filter(f => f.startsWith(`apps/${appName}/test/`));
      const crossPattern = standaloneCrossTests[appName];
      const crossTests = crossPattern ? vitest.filter(f => crossPattern.test(f)) : [];
      ownTests.forEach(f => selected.add(f));
      crossTests.forEach(f => selected.add(f));
      reasons.push({ file, rule: `独立子应用兜底（${appName}）：${ownTests.length} 个应用测试${crossTests.length ? ` + ${crossTests.length} 个联动测试` : ''}` });
      continue;
    }

    const packageRoot = /^packages\/[^/]+\//.exec(file)?.[0];
    const packageTests = packageRoot ? vitest.filter(f => f.startsWith(`${packageRoot}test/`)) : [];
    if (packageTests.length) {
      packageTests.forEach(f => selected.add(f));
      reasons.push({ file, rule: `工作区包兜底（${packageRoot}：${packageTests.length} 个包内测试）` });
      continue;
    }

    mode = 'full';
    reasons.push({ file, rule: '共享基础设施或未映射影响范围，完整回归' });
  }

  // 所有独立子应用（apps/<非 web>/）默认隔离：
  // 除非改到了该子应用自身、改了全局依赖/配置（sharedInputs）、显式 --full 或基线不可用，否则在全量兜底时不拉入无关子应用测试。
  let fullTests = vitest;
  if (!full && baseValid) {
    const hasSharedInput = files.some(f => sharedInputs.test(f));
    if (!hasSharedInput) {
      const allStandaloneApps = [...new Set(vitest.map(standaloneAppName).filter(Boolean))].sort();
      const skippedApps = [];
      for (const app of allStandaloneApps) {
        const touched = files.some(f => f.startsWith(`apps/${app}/`));
        if (touched) continue;
        const isAppTest = f => f.startsWith(`apps/${app}/test/`) && !SMOKE_TESTS.includes(f);
        if (mode === 'full') {
          const before = fullTests.length;
          fullTests = fullTests.filter(f => !isAppTest(f));
          if (fullTests.length < before) skippedApps.push(app);
        }
        // 注意：按需模式下如果某条跨应用依赖图确实显式命中了联动测试（如改平台 API 影响挑战岛），保留；
        // 但全量兜底绝不把未改动的独立子应用拉进来。
      }
      if (skippedApps.length) {
        reasons.push({ file: '*', rule: `独立子应用未受直接改动，全量兜底跳过（${skippedApps.join('、')}；夜间回归照跑）` });
      }
    }
  }
  // 控制器单测（scripts/test/*.test.mjs）测的是部署、门禁、验证服务这些脚本，全部 35 个约 90 秒（单 test-gate.test.mjs 就要 87 秒），
  // 以前每次部署都全跑。改动全在 scripts/ 之外（应用、包、文档）时，这些脚本没变，只跑 6 个关键控制器检查（约 25 秒）；
  // 动了 scripts/ 下任何文件、根目录文件或完整回归，照旧全跑。
  const touchesControllers = [...new Set(files)].some(f => !/^\.shots\/[^/]+\.(png|jpe?g|webp)$/i.test(f) && !/^(apps|packages|docs|tests|artifacts|shots|designs|videos|evidence|\.acceptance|\.artifacts)\//.test(f) && !/^(README|AGENTS|CLAUDE)\.md$/.test(f));
  // 设计文档（原则、模式、基线）的体量与链接门槛（scripts/test/design-docs.test.mjs）：改了 docs/design/ 或技能的基线解析就得带上。
  const touchesDesignDocs = [...new Set(files)].some(f => /^docs\/design\/(ui-principles|platform-baseline|patterns\/|components\/|standard-pages\.md)/.test(f) || f === 'skills/platform/ui-design-refinement/scripts/lib/baseline.mjs');
  // 设计变更日志门禁（scripts/test/design-changelog.test.mjs）：规范性文件（设计文档、界面打磨技能、设计工具脚本、主样式表）一动就带上，缺日志在这里被拦下。
  const touchesDesignWatched = [...new Set(files)].some(f => /^(docs\/design\/|skills\/platform\/ui-design-refinement\/|scripts\/design-|docs\/requirements\/self-heal\/ui-rulings\.md$|apps\/web\/public\/styles\.css$)/.test(f));
  const STYLE_LINTS = [
    ...staticChecksFor(files),
    ...(touchesDesignDocs ? ['scripts/test/design-docs.test.mjs', 'scripts/test/design-components.test.mjs'] : []),
    ...(touchesDesignWatched ? ['scripts/test/design-changelog.test.mjs', 'scripts/test/design-usability.test.mjs', 'scripts/test/design-inspection-plan.test.mjs'] : [])
  ];
  const controllerTests = mode === 'full' || touchesControllers ? nodeTests
    : [...new Set([...SMOKE_NODE_TESTS, ...STYLE_LINTS])].filter(f => nodeTests.includes(f)).sort();
  if (controllerTests.length < nodeTests.length) reasons.push({ file: '*', rule: `没有改动部署/门禁脚本，控制器单测只跑 ${controllerTests.length} 个关键检查（共 ${nodeTests.length} 个）` });
  return { version: 1, mode, changedFiles: [...new Set(files)].sort(), reasons, tests: mode === 'full' ? fullTests : [...selected].sort(), nodeTests: controllerTests };
}
