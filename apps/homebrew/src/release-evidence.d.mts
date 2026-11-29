export const REQUIRED_CHECKS: readonly string[];
export function assertReleaseEvidence(report: unknown, expected: {commit: string; version: string; latest: string}): void;
