import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { validatePayload } from '../src/payload.mjs';
import { CORE_COMPONENTS } from '../src/initialization.mjs';
import { renderFormula } from '../src/formula.mjs';
import { omittedApps, shippedApps } from '../../web/src/app-manifest.mjs';

function payload(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-brew-payload-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const text = 'console.log("test");\n'; writeFileSync(join(dir, 'main.mjs'), text);
  const manifest = { schema: 1, edition: 'mac-local-core', arch: 'arm64', entry: 'main.mjs', version: '0.1.0', components: CORE_COMPONENTS,
    files: { 'main.mjs': createHash('sha256').update(text).digest('hex') } };
  const save = () => writeFileSync(join(dir, 'distribution.json'), JSON.stringify(manifest));
  save(); return { dir, manifest, save };
}
test('payload validation rejects tampering, hidden user data, extra files and symlinks', t => {
  const f = payload(t); assert.equal(validatePayload(f.dir).version, '0.1.0');
  writeFileSync(join(f.dir, 'main.mjs'), 'tampered'); assert.throws(() => validatePayload(f.dir), /校验失败/);
  writeFileSync(join(f.dir, 'main.mjs'), 'console.log("test");\n');
  writeFileSync(join(f.dir, 'extra'), 'extra'); assert.throws(() => validatePayload(f.dir), /未登记/); rmSync(join(f.dir, 'extra'));
  mkdirSync(join(f.dir, 'credentials')); writeFileSync(join(f.dir, 'credentials/auth.json'), '{}');
  assert.throws(() => validatePayload(f.dir), /排除项/); rmSync(join(f.dir, 'credentials'), { recursive: true });
  symlinkSync('/tmp', join(f.dir, 'link')); assert.throws(() => validatePayload(f.dir), /符号链接/);
});
test('manifest traversal cannot authorize outside files', t => {
  const f = payload(t); f.manifest.files['../outside'] = 'a'.repeat(64); f.save();
  assert.throws(() => validatePayload(f.dir), /清单无效/);
});
test('formula uses fixed versions, actual checksum, stable opt path and executable wrapper', () => {
  const formula = renderFormula({ repository: 'owner/pi-agent', version: '1.2.3', sha256: 'b'.repeat(64) });
  assert.match(formula, /releases\/download\/v1\.2\.3\/pi-agent-1\.2\.3-macos-arm64\.tar\.gz/);
  assert.match(formula, /sha256 "b{64}"/); assert.match(formula, /opt_libexec/); assert.match(formula, /chmod 0755/);
  for (const repository of ['owner/repo";system("bad")', '../repo', 'https://example.com']) assert.throws(() => renderFormula({ repository, version: '1.2.3', sha256: 'b'.repeat(64) }));
  assert.throws(() => renderFormula({ repository: 'owner/repo', version: 'latest', sha256: 'b'.repeat(64) }));
});

function registeredFile(f, rel, text = 'synthetic fixture') {
  const path = join(f.dir, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  f.manifest.files[rel] = createHash('sha256').update(text).digest('hex');
  f.save();
}

test('payload accepts shipped samples while keeping omitted games and user data excluded', t => {
  const f = payload(t);
  for (const id of ['challenge-island', 'word-detective', 'ring-toss']) {
    const rel = `layout/apps/${id}/index.html`;
    mkdirSync(join(f.dir, 'layout/apps', id), { recursive: true });
    writeFileSync(join(f.dir, rel), '<html></html>');
    f.manifest.files[rel] = createHash('sha256').update('<html></html>').digest('hex');
  }
  f.save(); assert.doesNotThrow(() => validatePayload(f.dir), 'shipped sample directories must be accepted');
  const omitted = omittedApps('homebrew').flatMap(app => [app.id, ...(app.artifacts ?? [])]);
  for (const id of new Set([...omitted, 'unlisted-demo'])) {
    const path = join(f.dir, 'layout/apps', id);
    mkdirSync(path); assert.throws(() => validatePayload(f.dir), /排除项/); rmSync(path, { recursive: true });
  }
});

test('payload accepts the public app registry and shared runtime resources', t => {
  const f = payload(t);
  for (const app of shippedApps('homebrew')) {
    for (const asset of app.assets) registeredFile(f, 'layout/apps/web/public/' + asset);
  }
  for (const rel of ['layout/apps/web/public/index.html', 'layout/apps/web/public/icons/app-icon.svg',
    'layout/apps/web/public/vendor/html-to-image.js', 'apps/homebrew/web/setup.js',
    'layout/apps/challenge-island/fonts/kai.woff2', 'layout/apps/ring-toss/js/physics.js',
    'layout/apps/word-detective/js/content.js']) registeredFile(f, rel);
  assert.doesNotThrow(() => validatePayload(f.dir));
});

test('a valid manifest hash cannot authorize an unlisted app, resource or instance file', t => {
  const cases = [
    'layout/apps/unlisted-demo/index.html', 'apps/unlisted-demo/index.html',
    'layout/apps/web/public/unlisted.js', 'layout/apps/web/public/unlisted.css',
    'layout/apps/web/public/icons/custom.png', 'layout/apps/web/public/app.js/extra.js',
    'layout/apps/web/public/APP.JS', 'layout/apps/web/public/vendor/saved.json',
    'layout/apps/web/src/server.ts', 'layout/apps/word-detective/js/physics.js',
    'layout/apps/ring-toss/js/local.js', 'layout/apps/challenge-island/fonts/personal.woff2',
    'layout/apps/ring-toss/data/save.json', 'apps/homebrew/web/private.js',
    'apps/homebrew/runtime-manifests/local/settings.json', 'layout/scripts/custom.mjs',
    'layout/packages/unknown/src/index.ts', 'layout/packages/domain/src/records.json',
    'layout/packages/domain/src/data/notes.ts', 'layout/packages/domain/src/backup/export.ts',
    'node_modules/unlisted/index.js', 'licenses/image-library/01-0123456789-private.json',
    'data/apps/example/state.json', 'instance/data/profile.json', 'credentials/admin.json',
    'self-mod/active.json', 'records.sqlite', 'bundle/backup.json', 'licenses/state.json',
    ...omittedApps('homebrew').flatMap(app => app.assets.map(asset => 'layout/apps/web/public/' + asset))
  ];
  const accepted = [];
  for (const rel of cases) {
    const f = payload(t);
    registeredFile(f, rel);
    try { validatePayload(f.dir); accepted.push(rel); }
    catch (error) { assert.match(error.message, /排除项/, rel); }
  }
  assert.deepEqual(accepted, []);
});

test('only inventoried dependencies can supply SDK code, never local credentials', t => {
  const f = payload(t);
  const name = '@anthropic-ai/sdk';
  const path = 'node_modules/' + name;
  registeredFile(f, path + '/package.json', JSON.stringify({ name }));
  registeredFile(f, path + '/lib/credentials/credential-chain.js');
  assert.throws(() => validatePayload(f.dir), /排除项/);
  registeredFile(f, 'third-party-packages.json', JSON.stringify({ schema: 1, packages: [{ name, path }] }));
  assert.doesNotThrow(() => validatePayload(f.dir));
  for (const file of ['.env', 'auth.json', 'lib/credentials/.env.js', 'lib/credentials/local.js', 'instance/data/info.json']) {
    const rel = path + '/' + file;
    registeredFile(f, rel);
    assert.throws(() => validatePayload(f.dir), /排除项/, file);
    rmSync(join(f.dir, rel));
    delete f.manifest.files[rel];
  }
});

test('the nested source archive and reused resource paths obey the same public list', t => {
  const f = payload(t);
  const stage = mkdtempSync(join(tmpdir(), 'pi-source-test-'));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  const pack = resources => {
    writeFileSync(join(stage, 'source-resources.json'), JSON.stringify(resources));
    registeredFile(f, 'source.tar.gz', execFileSync('/usr/bin/tar', ['-czf', '-', '-C', stage, '.'],
      { env: { ...process.env, COPYFILE_DISABLE: '1' } }));
  };
  const name = 'apps/web/public/app.js';
  registeredFile(f, 'layout/' + name);
  const hash = f.manifest.files['layout/' + name];
  pack({ [name]: hash });
  assert.doesNotThrow(() => validatePayload(f.dir));
  pack({ 'apps/unlisted-demo/private.js': hash });
  assert.throws(() => validatePayload(f.dir), /源码/);
  pack({ [name]: '0'.repeat(64) });
  assert.throws(() => validatePayload(f.dir), /源码/);
  mkdirSync(join(stage, 'apps/web/public'), { recursive: true });
  pack({});
  assert.throws(() => validatePayload(f.dir), /未登记的目录/);
  writeFileSync(join(stage, 'apps/web/public/local.js'), 'fixture');
  pack({});
  assert.throws(() => validatePayload(f.dir), /源码/);
});
