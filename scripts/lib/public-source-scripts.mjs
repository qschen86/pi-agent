// 公开源码包额外带出的脚本（单一事实来源）：维护者导出（public-export.mjs）与公开树自己重建
// （build-homebrew-release.mjs 的整目录拷贝路径）共用这一份清单，新增部署 / 设计脚本时不会只改一边。
// 基础应用「部署队列」在构建时 import 这些脚本，源码包缺它们就无法离线重建。
export const PUBLIC_SCRIPTS = [
  'scripts/build-homebrew-release.mjs', 'scripts/build-homebrew-payload.mjs', 'scripts/check-homebrew-payload.mjs',
  'scripts/prepare-homebrew-image-sources.py', 'scripts/runtime-record.mjs', 'scripts/prepare-dependencies.mjs',
  'scripts/deploy-failure-policy.mjs', 'scripts/deploy-failure-policy.d.mts', 'scripts/deploy-when-idle.mjs', 'scripts/deploy-when-idle.d.mts',
  'scripts/deployment-actions.mjs', 'scripts/deployment-actions.d.mts', 'scripts/preview-red.mjs', 'scripts/preview-red.d.mts',
  'scripts/design-changelog.mjs', 'scripts/design-changelog.d.mts', 'scripts/typecheck-worktree.mjs', 'scripts/typecheck-worktree.d.mts',
  'scripts/design-polish-targets.mjs', 'scripts/design-polish-targets.d.mts', // Web 检查器与 runtime 共用的静态依赖
  'scripts/lib/public-source-scripts.mjs', 'scripts/lib/public-source-scripts.d.mts', 'scripts/lib/public-transform.mjs',
  'scripts/public-release/verify-release-integrity.mjs', 'scripts/public-release/design-assets.mjs' // 候选构建的设计资产检查
];
