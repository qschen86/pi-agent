import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { validatePayload } from '../../apps/homebrew/src/payload.mjs';
import { assertSafeTree, scanSecrets } from '../../apps/homebrew/src/release-safety.mjs';
import { checkReleaseDesign } from './design-assets.mjs';

const options = Object.fromEntries(process.argv.slice(2).reduce((out, item, i, all) => { if (i % 2 === 0) out.push([item.replace(/^--/, ''), all[i + 1]]); return out; }, []));
for (const key of ['release', 'pi-source', 'npm-source', 'image-sources', 'evidence']) assert.ok(options[key], `Missing ${key}`);
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const root = mkdtempSync(join(tmpdir(), 'pi-release-integrity-'));
rmSync(join(options.evidence, 'integrity.json'), { force: true });
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 900_000, maxBuffer: 16 * 1024 ** 2, stdio: ['ignore', 'pipe', 'pipe'] });
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const unpack = (archive, target) => {
  const names = run('/usr/bin/tar', ['-tzf', archive]).trim().split('\n');
  assert.ok(names.every(name => !name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..')), 'Unsafe archive path');
  assert.ok(run('/usr/bin/tar', ['-tvzf', archive]).trim().split('\n').every(line => /^[d-]/.test(line)), 'Archive links or special files');
  mkdirSync(target);
  run('/usr/bin/tar', ['-xzf', archive, '-C', target]);
};
let stage = 'asset verification';
try {
  const expected = [`pi-agent-${version}-macos-arm64.tar.gz`, `pi-agent-${version}-source.tar.gz`, `pi-agent-${version}-image-library-sources.tar.gz`, 'pi-agent.rb', 'INSTALL.md', 'SHA256SUMS'];
  assert.deepEqual(readdirSync(options.release).sort(), expected.sort(), 'Unexpected or missing release asset');
  const sums = readFileSync(join(options.release, 'SHA256SUMS'), 'utf8').trim().split('\n');
  assert.equal(sums.length, expected.length - 1);
  for (const file of expected.filter(file => file !== 'SHA256SUMS')) assert.ok(sums.includes(`${digest(join(options.release, file))}  ${file}`), 'Asset checksum mismatch');
  stage = 'archive inspection';
  const payload = join(root, 'payload'), source = join(root, 'source'), imageSources = join(root, 'image-sources');
  unpack(join(options.release, `pi-agent-${version}-macos-arm64.tar.gz`), payload);
  unpack(join(options.release, `pi-agent-${version}-source.tar.gz`), source);
  unpack(join(options.release, `pi-agent-${version}-image-library-sources.tar.gz`), imageSources);
  const manifest = validatePayload(payload);
  assert.equal(manifest.version, version);
  assertSafeTree(payload);
  const customSource = join(root, 'custom-source');
  unpack(join(payload, 'source.tar.gz'), customSource);
  assertSafeTree(customSource);
  assert.equal(JSON.parse(readFileSync(join(customSource, 'package.json'))).version, version);
  const resources = JSON.parse(readFileSync(join(customSource, 'source-resources.json')));
  for (const [name, hash] of Object.entries(resources)) {
    assert.ok(/^(apps|packages)\//.test(name) && !name.split('/').includes('..'));
    assert.equal(manifest.files['layout/' + name], hash, 'Custom resource mismatch');
  }
  assertSafeTree(source);
  assertSafeTree(imageSources);
  const receipt = JSON.parse(readFileSync(join(imageSources, 'source-receipt.json'), 'utf8'));
  assert.equal(receipt.complete, true);
  assert.ok(receipt.sources.every(item => /^[\w.+-]+$/.test(item.file)), 'Unsafe corresponding-source path');
  assert.deepEqual(receipt, JSON.parse(readFileSync(join(payload, 'licenses/image-library-source-receipt.json'), 'utf8')));
  assert.deepEqual(readdirSync(imageSources).sort(), ['build-recipe', 'notices', 'source-receipt.json', ...receipt.sources.map(item => item.file)].sort(), 'Unexpected corresponding-source file');
  for (const item of receipt.sources) assert.equal(digest(join(imageSources, item.file)), item.sha256);
  for (const file of ['pi-agent.rb', 'INSTALL.md', 'SHA256SUMS']) {
    assert.equal(scanSecrets(file, readFileSync(join(options.release, file), 'utf8')).length, 0, 'Sensitive release metadata');
  }
  const sourceRoot = join(source, `pi-agent-${version}-source`);
  const inventory = JSON.parse(readFileSync(join(payload, 'third-party-packages.json'), 'utf8')).packages;
  for (const name of ['npm', 'tsx', '@earendil-works/pi-coding-agent']) assert.ok(inventory.some(pkg => pkg.name === name), 'Missing core dependency');
  for (const pkg of inventory) {
    assert.ok(pkg.licenseFiles?.length, 'Missing dependency license');
    for (const file of pkg.licenseFiles) {
      assert.ok(!file.startsWith('/') && !file.split('/').includes('..') && !file.includes('\\'));
      assert.ok(readFileSync(join(payload, file)).length > 20, 'Empty license');
    }
  }
  for (const file of ['main.mjs', 'bin/node', 'bin/pi', 'bin/pi-runtime', 'bundle/core.mjs', 'runtime-locations.json']) assert.ok(existsSync(join(payload, file)), 'Missing runtime entry');
  const html = readFileSync(join(payload, 'layout/apps/web/public/index.html'), 'utf8');
  for (const [, file] of html.matchAll(/(?:src|href)="\/([^"?#]+\.(?:js|css))(?:[?"#])/g)) assert.ok(existsSync(join(payload, 'layout/apps/web/public', file)), 'Missing static asset');
  // Rebuild from the actual published source archive, with a clean lockfile install.
  console.log('Archive safety, checksums, dependency licenses and static resources: passed');
  // 设计资产：必要资产缺失、私有资产漏出就拦；装完冒烟跑不起来（环境 / 网络）只提醒并写进证据。
  stage = 'design assets';
  const designAssets = checkReleaseDesign(sourceRoot, { stage: 'assets' });
  assert.equal(designAssets.decision, 'pass', `Design assets: ${designAssets.detail}`);
  console.log(`Design assets in source archive: passed (${designAssets.total} files)`);
  stage = 'source lockfile installation';
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], sourceRoot);
  stage = 'design smoke';
  const designSmoke = checkReleaseDesign(sourceRoot, { stage: 'installed' });
  assert.notEqual(designSmoke.decision, 'block', `Design smoke: ${designSmoke.detail}`);
  if (designSmoke.decision === 'warn') console.warn(`::warning title=Design smoke unavailable::${designSmoke.detail}`);
  else console.log('Design contract parsing and honest-unavailable panel after clean install: passed');
  stage = 'source rebuild';
  const rebuilt = join(root, 'rebuilt');
  run(process.execPath, ['scripts/build-homebrew-payload.mjs', '--output', rebuilt, '--pi-source', options['pi-source'], '--npm-source', options['npm-source'], '--image-sources', options['image-sources']], sourceRoot);
  const rebuiltManifest = validatePayload(rebuilt);
  assert.deepEqual(rebuiltManifest.components, manifest.components);
  assert.equal(rebuiltManifest.version, manifest.version);
  assert.deepEqual(Object.keys(rebuiltManifest.files).sort(), Object.keys(manifest.files).sort(), 'Rebuild file inventory drift');
  const identities = tree => JSON.parse(readFileSync(join(tree, 'third-party-packages.json'), 'utf8')).packages.map(p => `${p.name}@${p.version}`).sort();
  assert.deepEqual(identities(rebuilt), identities(payload), 'Rebuild dependency drift');
  assertSafeTree(rebuilt);
  console.log('Source rebuild and inventory comparison: passed');
  stage = 'original payload smoke';
  run(process.execPath, ['scripts/check-homebrew-payload.mjs', payload], process.cwd());
  stage = 'rebuilt payload smoke';
  run(process.execPath, ['scripts/check-homebrew-payload.mjs', rebuilt], sourceRoot);
  mkdirSync(options.evidence, { recursive: true });
  writeFileSync(join(options.evidence, 'integrity.json'), JSON.stringify({ schema: 1, version, archiveHash: digest(join(options.release, `pi-agent-${version}-macos-arm64.tar.gz`)), assetManifestHash: digest(join(options.release, 'SHA256SUMS')), security: true, packageIntegrity: true, sourceRebuild: true, payloadSmoke: true, designAssets: { policy: designAssets.policy, assets: 'ok', smoke: designSmoke.status, ...(designSmoke.decision === 'warn' ? { warning: designSmoke.detail } : {}) } }, null, 2));
  console.log('Release security, integrity, source rebuild and payload smoke: passed');
} catch (error) {
  // Child stderr may contain upstream configuration; never echo it or command arguments.
  console.error(`Release integrity gate failed at ${stage}: ${error?.code && error.code !== 'ERR_ASSERTION' ? 'subprocess failure' : String(error.message).split('\n')[0]}`);
  process.exitCode = 1;
} finally { rmSync(root, { recursive: true, force: true }); }
