import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSelfMod, rollback, selectedBuild } from '../src/self-mod.mjs';
import { digest } from '../src/self-mod-gates.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'custom-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const payload = join(root, 'package'), source = join(root, 'source');
  mkdirSync(payload); mkdirSync(source);
  let workspace, calls = 0, switches = 0, fail = false;
  const hooks = {
    idle() {}, restart() { switches++; },
    start(dir, prompt) { workspace = dir; calls++; return 'rt-' + calls; }
  };
  function release(version, conflict = false) {
    writeFileSync(join(source, 'package.json'), JSON.stringify({ version }));
    writeFileSync(join(source, 'label'), conflict ? 'new label\n' : 'old label\n');
    const archive = join(payload, 'source.tar.gz');
    execFileSync('/usr/bin/tar', ['-czf', archive, '-C', source, '.'], { env: { COPYFILE_DISABLE: '1' } });
    writeFileSync(join(payload, 'distribution.json'), JSON.stringify({ version, files: { 'source.tar.gz': digest(archive) } }));
    return createSelfMod({ root, payload, version, tools: async () => 'cached', build: async ({ base, source }) => {
      if (fail) return { failed: 'typecheck', gates: { typecheck: 'failed' } };
      const id = randomUUID(), dir = join(base, 'builds', id);
      mkdirSync(join(dir, 'bundle'), { recursive: true });
      mkdirSync(join(dir, 'layout/apps/web/public'), { recursive: true });
      writeFileSync(join(dir, 'layout/apps/web/public/index.html'), '<html>');
      const file = join(dir, 'bundle/core.mjs');
      writeFileSync(file, readFileSync(join(source, 'label')));
      return { id, hash: digest(file), gates: { smoke: 'passed' } };
    } });
  }
  async function action(controller, name) {
    assert.equal(controller.enqueue(name, hooks, controller.status().report?.id), true, name);
    assert.equal(controller.enqueue(name, hooks), false);
    await controller.wait();
    assert.equal(controller.status().error, undefined, name);
  }
  async function customize() {
    const c = release('0.1.0');
    await action(c, 'enable'); await action(c, 'edit');
    writeFileSync(join(workspace, 'label'), 'mine\n');
    fail = true;
    await action(c, 'deliver');
    assert.equal(selectedBuild(root, payload), payload);
    assert.equal(c.status().last.typecheck, 'failed');
    fail = false;
    await action(c, 'deliver');
    assert.equal(readFileSync(join(selectedBuild(root, payload), 'bundle/core.mjs'), 'utf8'), 'mine\n');
    return c;
  }
  return { root, payload, release, action, customize, hooks, workspace: () => workspace, calls: () => calls, switches: () => switches };
}

test('failed delivery stays official, rollback keeps the build, tampering fails closed', async t => {
  const f = fixture(t); await f.customize();
  await f.action(f.release('0.1.0'), 'rollback');
  assert.equal(selectedBuild(f.root, f.payload), f.payload);
  await f.action(f.release('0.1.0'), 'restore');
  writeFileSync(join(selectedBuild(f.root, f.payload), 'bundle/core.mjs'), 'bad');
  assert.throws(() => selectedBuild(f.root, f.payload));
  rollback(f.root, 'failed');
  assert.equal(selectedBuild(f.root, f.payload), f.payload);
  assert.equal(existsSync(join(f.root, 'data')), false);
});
test('clean upgrade previews locally, defers across restart, then activates the checked commit', async t => {
  const f = fixture(t);
  await f.customize();
  const old = selectedBuild(f.root, f.payload);
  const c = f.release('0.2.0');
  c.start(); await c.wait();
  assert.equal(c.status().report?.merged, 1);
  assert.equal(c.status().report.gates.smoke, 'passed');
  assert.equal(c.enqueue('migrate', f.hooks, 'stale'), false);
  await f.action(c, 'defer');
  const next = f.release('0.2.0');
  next.start();
  assert.equal(next.status().report.deferred, true);
  assert.equal(selectedBuild(f.root, f.payload), old);
  await f.action(next, 'migrate');
  assert.equal(next.status().baseline, '0.2.0');
  assert.notEqual(selectedBuild(f.root, f.payload), old);
  assert.equal(f.calls(), 1);
});
test('conflicts only start a migration session on explicit selection and require new gates', async t => {
  const f = fixture(t);
  await f.customize();
  const c = f.release('0.2.0', true);
  c.start(); await c.wait();
  assert.deepEqual(c.status().report?.conflicts, [{ file: 'label', hunks: 1, lines: 2 }]);
  assert.equal(f.calls(), 1);
  assert.equal(f.switches(), 1);
  await f.action(c, 'migrate');
  assert.equal(f.calls(), 2);
  writeFileSync(join(f.workspace(), 'label'), 'resolved\n');
  await f.action(c, 'deliver');
  assert.equal(c.status().baseline, '0.2.0');
  assert.equal(f.switches(), 2);
});
test('discard archives custom HEAD before choosing official', async t => {
  const f = fixture(t);
  await f.customize();
  const c = f.release('0.2.0', true);
  c.start(); await c.wait();
  await f.action(c, 'discard');
  const state = JSON.parse(readFileSync(join(f.root, 'self-mod/active.json')));
  assert.equal(selectedBuild(f.root, f.payload), f.payload);
  assert.equal(execFileSync('git', ['-C', join(f.root, 'self-mod/repo'), 'show', state.archive + ':label'], { encoding: 'utf8' }), 'mine\n');
  assert.equal(f.calls(), 1);
});

test('an old draft cannot replace a new official release and can be set aside without deletion', async t => {
  const f = fixture(t);
  const old = f.release('0.1.0');
  await f.action(old, 'enable');
  await f.action(old, 'edit');
  const draft = join(f.workspace(), 'draft');
  writeFileSync(draft, 'unfinished');
  const next = f.release('0.2.0');
  assert.equal(next.status().outdated, true);
  assert.equal(next.enqueue('deliver', f.hooks), false);
  await f.action(next, 'park');
  await f.action(next, 'edit');
  assert.equal(readFileSync(draft, 'utf8'), 'unfinished');
  assert.equal(JSON.parse(readFileSync(join(f.workspace(), 'package.json'))).version, '0.2.0');
});
