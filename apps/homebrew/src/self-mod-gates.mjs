import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { constants, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rename, rm, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
export const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const environment = dir => ({
  HOME: dir, TMPDIR: dir, PATH: dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin',
  LANG: 'en_US.UTF-8', CI: '1', PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1'
});
export async function extractSource(payload, dir) {
  const archive = join(payload, 'source.tar.gz');
  const manifest = JSON.parse(readFileSync(join(payload, 'distribution.json')));
  if (digest(archive) !== manifest.files['source.tar.gz']) throw Error('source');
  await exec('/usr/bin/tar', ['-xzf', archive, '-C', dir], { env: environment(dir) });
  const index = join(dir, 'source-resources.json');
  if (existsSync(index)) {
    for (const [name, sha] of Object.entries(JSON.parse(readFileSync(index)))) {
      if (!/^(apps|packages)\//.test(name) || name.split('/').includes('..')) throw Error('resource');
      const installed = join(payload, 'layout', name);
      if (digest(installed) !== sha) throw Error('resource');
      await cp(installed, join(dir, name), { force: false, errorOnExist: true });
    }
    await rm(index);
  }
  if (JSON.parse(readFileSync(join(dir, 'package.json'))).version !== manifest.version) throw Error('version');
}

// Only use the official lock, never a package manager configuration from the editable tree.
export async function installTools(base, payload, source, offline) {
  const lock = digest(join(source, 'package-lock.json'));
  const root = join(base, 'tooling'), target = join(root, lock);
  if (existsSync(join(target, 'ready'))) return target;
  await mkdir(root, { recursive: true });
  const stage = await mkdtemp(join(root, 'install-'));
  try {
    const packages = JSON.parse(readFileSync(join(source, 'package-lock.json'))).packages;
    for (const name of Object.keys(packages)) {
      if (name && !/^(apps|packages)\/[\w-]+$/.test(name)) continue;
      await cp(join(source, name, 'package.json'), join(stage, name, 'package.json'));
    }
    await cp(join(source, 'package-lock.json'), join(stage, 'package-lock.json'));
    const args = ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--include=dev', '--cache', join(root, 'cache')];
    if (offline) args.push('--offline');
    await exec(process.execPath, [join(payload, 'node_modules/npm/bin/npm-cli.js'), ...args], {
      cwd: stage, env: environment(stage), timeout: 300_000
    });
    writeFileSync(join(stage, 'ready'), lock);
    await rename(stage, target);
    return target;
  } finally { await rm(stage, { recursive: true, force: true }); }
}

const smoke = fileURLToPath(new URL('./self-mod-smoke.mjs', import.meta.url));
export async function checkBuild({ base, payload, source, tools, changed, progress }) {
  const id = randomUUID(), output = join(base, 'builds', id);
  const tmp = await mkdtemp(join(base, 'check-'));
  const dir = join(tmp, 'src'), modules = join(tools, 'node_modules');
  const gates = {};
  let step;
  const enter = name => { if (step) gates[step] = 'passed'; step = name; progress(name); };
  const subpath = path => '(subpath ' + JSON.stringify(realpathSync(path)) + ')';
  try {
    enter('typecheck');
    await cp(source, dir, { recursive: true, filter: name => name !== join(source, '.git') });
    await symlink(modules, join(dir, 'node_modules'));
    // Candidate code, tests and start-up run without the user's HOME, credentials or external network.
    const run = async (...args) => {
      const profile = [
        '(version 1)', '(allow default)', '(deny network*)', '(deny file-write*)',
        '(deny file-read-data ' + subpath(homedir()) + ' ' + subpath(dirname(base)) + ')',
        '(allow file-read-data ' + [tmp, tools, smoke, process.execPath].map(subpath).join(' ') + ')',
        '(allow file-write* ' + subpath(tmp) + ' (literal "/dev/null"))',
        ...(step === 'smoke' ? ['(allow network-bind network-inbound (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))'] : [])
      ].join('\n');
      await exec('/usr/bin/sandbox-exec', ['-p', profile, process.execPath, ...args], {
        cwd: dir, env: environment(tmp), timeout: step === 'smoke' ? 45000 : 180000, maxBuffer: 4 * 1024 ** 2
      });
    };
    const config = join(dir, 'tsconfig.custom.json');
    writeFileSync(config, JSON.stringify({ extends: './tsconfig.base.json', compilerOptions: {
      noEmit: true, paths: { '@pi-agent/*': ['./packages/*/src/index.ts'] }
    }, include: ['apps/homebrew/src/**/*.ts', 'apps/web/src/**/*.ts', 'packages/*/src/**/*.ts'] }));
    await run(join(modules, 'typescript/bin/tsc'), '-p', config);
    enter('tests');
    const tests = new Set(['apps/homebrew/test/native-model-port.test.ts']);
    const nodeTests = new Set(['apps/homebrew/test/workspace-repo.test.mjs']);
    for (const file of changed) {
      const match = /^((?:packages\/[\w-]+|apps\/homebrew)\/)(?:src|test)\/(?:.*\/)?([\w-]+)(?:\.test)?\.(ts|mjs)$/.exec(file);
      if (!match) continue;
      const test = match[1] + 'test/' + match[2] + '.test.' + match[3];
      if (existsSync(join(dir, test))) (match[3] === 'ts' ? tests : nodeTests).add(test);
    }
    writeFileSync(join(dir, 'vitest.custom.mjs'), 'export default {test:{cache:false},resolve:{alias:[{find:/^@pi-agent[/](.*)$/,replacement:process.cwd()+"/packages/$1/src/index.ts"}]}}');
    await run(join(modules, 'vitest/vitest.mjs'), 'run', '--config', 'vitest.custom.mjs', '--maxWorkers=1', '--minWorkers=1', ...tests);
    await run('--test', ...nodeTests);
    for (const file of changed) if (/^apps\/web\/public\/.*\.js$/.test(file) && existsSync(join(dir, file))) await run('--check', join(dir, file));
    enter('build');
    const build = join(tmp, 'output');
    const assetsOnly = changed.every(file => file.startsWith('apps/web/public/'));
    const method = assetsOnly ? 'buildAssets' : 'buildCore';
    await run('--input-type=module', '-e', `import {${method}} from "./scripts/lib/homebrew-core.mjs"; await ${method}(process.cwd(), process.argv[1])`, build);
    // APFS clones keep the old runtime usable after brew cleanup removes its Cellar directory.
    const runtimeFiles = ['node_modules', 'bin', 'runtime-locations.json', 'package.json'];
    if (assetsOnly) runtimeFiles.push('bundle', 'layout/packages', 'layout/scripts');
    for (const file of runtimeFiles) {
      await cp(join(payload, file), join(build, file), { recursive: true, mode: constants.COPYFILE_FICLONE, force: false, errorOnExist: true });
    }
    enter('smoke');
    await run(smoke, build, join(tmp, 'instance'));
    gates.smoke = 'passed';
    await mkdir(dirname(output), { recursive: true });
    await rename(build, output);
    return { id, gates, hash: digest(join(output, 'bundle/core.mjs')) };
  } catch (error) {
    gates[step] = 'failed';
    const detail = String([error.stderr, error.stdout].filter(Boolean).join('\n') || error.code || 'failed')
      .replace(/\x1b\[[0-9;]*m/g, '').replaceAll(tmp, '.').replaceAll(base, '.').replaceAll(homedir(), '~').slice(0, 2000);
    writeFileSync(join(base, 'last-check.log'), step + '\n' + detail, { mode: 0o600 });
    return { gates, failed: step, detail };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}
