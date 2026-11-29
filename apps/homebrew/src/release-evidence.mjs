export const REQUIRED_CHECKS = Object.freeze([
  'brewInstall', 'brewTest', 'isolatedInstance', 'http', 'browser', 'restart', 'dataUpgrade',
  'security', 'packageIntegrity', 'sourceRebuild', 'payloadSmoke', 'coreFlows', 'cleanData', 'runtimeProbe',
]);
/** 发布物是源码包：真实模型/工具任务要使用者自己的 key，CI 不持有凭据时记 not-run 而不是假报 passed。 */
const OPTIONAL_MODEL_TASKS = Object.freeze(['passed', 'not-run']);
export function assertReleaseEvidence(report, expected) {
  if (report?.status !== 'passed' || report.sha !== expected.commit || report.version !== expected.version || report.baseline !== expected.latest ||
      REQUIRED_CHECKS.some(key => report[key] !== true) || !OPTIONAL_MODEL_TASKS.includes(report.modelTask) || !OPTIONAL_MODEL_TASKS.includes(report.toolTask) || !/^[a-f0-9]{64}$/.test(report.assetManifestHash ?? '')) {
    throw Error('候选安全、完整性或功能验收不完整，禁止发布');
  }
}
