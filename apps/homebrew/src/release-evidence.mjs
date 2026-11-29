export const REQUIRED_CHECKS = Object.freeze([
  'brewInstall', 'brewTest', 'isolatedInstance', 'http', 'browser', 'restart', 'dataUpgrade',
  'security', 'packageIntegrity', 'sourceRebuild', 'payloadSmoke', 'coreFlows', 'cleanData',
]);
export function assertReleaseEvidence(report, expected) {
  if (report?.status !== 'passed' || report.sha !== expected.commit || report.version !== expected.version || report.baseline !== expected.latest ||
      REQUIRED_CHECKS.some(key => report[key] !== true) || report.modelTask !== 'passed' || report.toolTask !== 'passed' || !/^[a-f0-9]{64}$/.test(report.assetManifestHash ?? '')) {
    throw Error('候选安全、完整性或功能验收不完整，禁止发布');
  }
}
