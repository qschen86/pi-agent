import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { scanSecrets, assertSafeTree } from '../src/release-safety.mjs';
import { REQUIRED_CHECKS, assertReleaseEvidence } from '../src/release-evidence.mjs';

test('release scanning blocks modern provider tokens, generic secrets, escaped tokens and private key material without exposing them', () => {
  for (const prefix of ['sk-', 'github_pat_', 'npm_', 'AIza', 'ghp_']) {
    const token = prefix + 'Q7m9v2Bx'.repeat(prefix === 'AIza' ? 4 : 8) + (prefix === 'AIza' ? 'abc' : '');
    const hits = scanSecrets('config.ts', token);
    assert.ok(hits.length, prefix);
    assert.ok(!JSON.stringify(hits).includes(token));
    assert.ok(scanSecrets('config.ts', token.replace(prefix[0], '\\u' + prefix.charCodeAt(0).toString(16).padStart(4, '0'))).length);
  }
  const value = 's8Kr6Lx3'.repeat(6);
  assert.ok(scanSecrets('config.json', JSON.stringify({ apiKey: value })).length);
  assert.ok(scanSecrets('config', ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + '\n' + value).length);
  assert.ok(scanSecrets('account.json', JSON.stringify({ private_key: ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + '\n' + value })).length);
  assert.equal(scanSecrets('validator.ts', "value.startsWith(" + JSON.stringify(['-----BEGIN', 'PRIVATE KEY-----'].join(' ')) + ')').length, 0);
});

test('safety gate rejects credential files, symlinks, and tokens in extensionless config', t => {
  const dir = mkdtempSync('/private/tmp/pi-release-safety-test-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, '.npmrc'), 'public registry config');
  assert.throws(() => assertSafeTree(dir), /安全检查失败/);
  rmSync(join(dir, '.npmrc'));
  writeFileSync(join(dir, 'config'), 'github_' + 'pat_' + 'Q7m9v2Bx'.repeat(8));
  assert.throws(() => assertSafeTree(dir), /安全检查失败/);
  rmSync(join(dir, 'config'));
  writeFileSync(join(dir, 'image.png'), Buffer.from('\0github_' + 'pat_' + 'Q7m9v2Bx'.repeat(8)));
  assert.throws(() => assertSafeTree(dir), /安全检查失败/);
  rmSync(join(dir, 'image.png'));
  symlinkSync('/tmp', join(dir, 'link'));
  assert.throws(() => assertSafeTree(dir), /链接或特殊文件/);
});

test('promotion requires every gate, real model and tool results, and exact candidate identity', () => {
  const expected = { commit: 'a'.repeat(40), version: '1.2.3', latest: 'v1.2.2' };
  const report = { status: 'passed', sha: expected.commit, version: expected.version, baseline: expected.latest, modelTask: 'passed', toolTask: 'passed', assetManifestHash: 'c'.repeat(64), ...Object.fromEntries(REQUIRED_CHECKS.map(key => [key, true])) };
  assert.doesNotThrow(() => assertReleaseEvidence(report, expected));
  for (const key of REQUIRED_CHECKS) for (const value of [false, undefined, 'passed']) assert.throws(() => assertReleaseEvidence({ ...report, [key]: value }, expected), /禁止发布/);
  for (const key of ['modelTask', 'toolTask']) for (const value of ['not-run', 'failed', undefined]) assert.throws(() => assertReleaseEvidence({ ...report, [key]: value }, expected), /禁止发布/);
  for (const key of ['sha', 'version', 'baseline', 'assetManifestHash']) assert.throws(() => assertReleaseEvidence({ ...report, [key]: 'mismatch' }, expected), /禁止发布/);
});
