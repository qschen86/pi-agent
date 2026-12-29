// 公开源码包额外带出的脚本（单一事实来源）：维护者导出（public-export.mjs）与公开树自己重建
// （build-homebrew-release.mjs 的整目录拷贝路径）共用这一份清单，新增部署 / 设计脚本时不会只改一边。
// 基础应用「部署队列」在构建时 import 这些脚本，源码包缺它们就无法离线重建。
export const PUBLIC_SCRIPTS = [
  'scripts/build-homebrew-release.mjs', 'scripts/build-homebrew-payload.mjs', 'scripts/check-homebrew-payload.mjs',
  'scripts/prepare-homebrew-image-sources.py', 'scripts/runtime-record.mjs', 'scripts/prepare-dependencies.mjs',
  'scripts/deploy-failure-policy.mjs', 'scripts/deploy-failure-policy.d.mts', 'scripts/deploy-when-idle.mjs', 'scripts/deploy-when-idle.d.mts', 'scripts/check-asset-versions.mjs', 'scripts/lib/asset-version.mjs', 'scripts/test-plan.mjs', // deploy-when-idle 的快车道分档 import 它
  'scripts/control-manifest.mjs', 'scripts/control-versions.mjs', 'scripts/control-versions.d.mts',
  'scripts/flaky-quarantine.mjs', // 部署守候读取夜检状态。界面范围判定由下方的 design-polish-targets 提供，证据台账留在宿主。
  'scripts/deploy-slot-guard.mjs', // deploy-when-idle 的部署槽位校验
  'scripts/gate-differential-policy.mjs', // deploy-failure-policy 的策略哈希与门禁差分判定共用
  'scripts/deployment-actions.mjs', 'scripts/deployment-actions.d.mts', 'scripts/preview-red.mjs', 'scripts/preview-red.d.mts',
  'scripts/design-changelog.mjs', 'scripts/design-changelog.d.mts', 'scripts/check-design-changelog.mjs', 'scripts/check-design-changelog.d.mts', 'scripts/css-append-merge.mjs', 'scripts/css-append-merge.d.mts', // deploy-when-idle / 部署队列的样式表纯追加合并
  'scripts/typecheck-worktree.mjs', 'scripts/typecheck-worktree.d.mts',
  'scripts/test-plan.mjs', // deploy-when-idle 的小改动快车道判定（lowRiskFiles）
  'scripts/design-polish-targets.mjs', 'scripts/design-polish-targets.d.mts', // Web 检查器与 runtime 共用的静态依赖
  'scripts/lib/public-source-scripts.mjs', 'scripts/lib/public-source-scripts.d.mts', 'scripts/lib/public-transform.mjs', 'scripts/lib/homebrew-core.mjs', 'scripts/lib/homebrew-resources.mjs',
  'scripts/ui-evidence.mjs', 'scripts/ui-evidence.d.mts', 'scripts/lib/ui-change.mjs', 'scripts/lib/ui-change.d.mts', 'scripts/lib/workspace-changes.mjs', 'scripts/lib/workspace-changes.d.mts', // runtime-sessions 宿主截图证据流程的静态依赖
  'scripts/public-release/verify-release-integrity.mjs', 'scripts/public-release/design-assets.mjs', // 候选构建的设计资产检查
  'scripts/verify/api.mjs', 'scripts/verify/api.d.mts', 'scripts/verify/job-store.mjs', 'scripts/verify/job-store.d.mts', 'scripts/verify/notify.mjs', 'scripts/verify/notify.d.mts',
  'scripts/verify/profiles.mjs', 'scripts/verify/redact.mjs', 'scripts/verify/report.mjs', 'scripts/verify/report.d.mts', 'scripts/verify/revision.mjs', 'scripts/verify/runner.mjs', // verify-service / platform-reports 的静态依赖
];
