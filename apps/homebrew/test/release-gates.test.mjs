import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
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

test('promotion requires every gate, honest model/tool status, and exact candidate identity', () => {
  const expected = { commit: 'a'.repeat(40), version: '1.2.3', latest: 'v1.2.2' };
  const report = { status: 'passed', sha: expected.commit, version: expected.version, baseline: expected.latest, modelTask: 'passed', toolTask: 'passed', assetManifestHash: 'c'.repeat(64), ...Object.fromEntries(REQUIRED_CHECKS.map(key => [key, true])) };
  assert.doesNotThrow(() => assertReleaseEvidence(report, expected));
  for (const key of REQUIRED_CHECKS) for (const value of [false, undefined, 'passed']) assert.throws(() => assertReleaseEvidence({ ...report, [key]: value }, expected), /禁止发布/);
  // 源码包发布不需要维护者的模型凭据：没跑就是 not-run，不能赖成 passed，也不能留着不填。
  assert.doesNotThrow(() => assertReleaseEvidence({ ...report, modelTask: 'not-run', toolTask: 'not-run' }, expected));
  for (const key of ['modelTask', 'toolTask']) for (const value of ['failed', 'skipped', 'true', undefined]) assert.throws(() => assertReleaseEvidence({ ...report, [key]: value }, expected), /禁止发布/);
  for (const key of ['sha', 'version', 'baseline', 'assetManifestHash']) assert.throws(() => assertReleaseEvidence({ ...report, [key]: 'mismatch' }, expected), /禁止发布/);
});

const workflowSource = () => {
  // 维护仓里工作流源文件在 scripts/public-release/，导出后的公开源码包里它是 .github/workflows/release.yml。
  const path = ['../../../.github/workflows/release.yml', '../../../scripts/public-release/candidate.yml']
    .map(candidate => new URL(candidate, import.meta.url)).find(url => existsSync(url));
  assert.ok(path, '找不到候选构建工作流（维护仓 scripts/public-release/candidate.yml 或公开包 .github/workflows/release.yml）');
  return readFileSync(path, 'utf8');
};

test('候选构建不向维护者要模型凭据：发布的是源码包，key 由使用者自己填', () => {
  const workflow = workflowSource();
  assert.ok(!workflow.includes('secrets.PI_RELEASE_MODEL_API_KEY'), '工作流不该再从仓库 secret 取模型凭据');
  assert.ok(!/Release blocked/.test(workflow), '缺少模型凭据不该让候选构建直接失败');
  assert.ok(workflow.includes('verify-release-candidate.mjs'), '干净机器上的安装验收仍要跑');
});

test('附件由构建机直传草稿 Release：200MB 级产物不回下载到维护者电脑再上传', () => {
  const workflow = workflowSource();
  assert.match(workflow, /^\s+attach:/m, '缺少把附件放到 Release 的任务');
  const attach = workflow.slice(workflow.search(/^\s+attach:/m));
  assert.match(attach, /contents:\s*write/, '上传附件需要写权限，且只给这一步');
  assert.ok(attach.includes('gh run download'), '附件要从本次构建产物里取，不能重新打包');
  assert.ok(attach.includes('sha256sum -c SHA256SUMS'), '上传前要再核一次候选附件');
  assert.ok(attach.includes('scripts/attach-release-assets.mjs'), '与维护者本机用同一份附件放置逻辑');
  assert.ok(attach.includes('--commit "$GITHUB_SHA"'), '草稿 Release 要指向本次候选提交');
  assert.ok(!/--draft=false/.test(attach), '构建机只建草稿，公开由维护者确认');
});
