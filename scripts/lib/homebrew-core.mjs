import { build } from 'esbuild';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { omittedSourcePattern } from '../../apps/web/src/app-manifest.mjs';
import { PUBLIC_SAMPLE_IDS, isPackageResource, isPublicResource } from './homebrew-resources.mjs';
import { genericSampleText, transformSampleAsset, transformArtifactRegistry, stubExports as stubSource, transformIndexHtml } from './public-transform.mjs';

// Both the release and a private build use exactly the same resource layout.
export async function buildCore(repo, output, anonymize = text => text) {
  const omitted = omittedSourcePattern('homebrew');
  const stubExports = path => stubSource(readFileSync(path, 'utf8'), path);
  const plugin = { name: 'core-edition', setup(builder) {
    builder.onResolve({ filter: /^ajv\/dist\/2020$/ }, () => ({ path: 'ajv/dist/2020.js', external: true }));
    builder.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: 'optional-claude', namespace: 'core-optional' }));
    builder.onLoad({ filter: /.*/, namespace: 'core-optional' }, () => ({ contents: 'export function query(){throw Error("Claude Code is an optional component")}; export const listSessions=async()=>[]; export const getSessionMessages=async()=>[]; export const getSessionInfo=async()=>null; export const resolveSettings=async()=>({});', loader: 'js' }));
    builder.onLoad({ filter: /\.ts$/ }, args => {
      if (omitted.test(args.path)) return { contents: stubExports(args.path), loader: 'ts' };
      let source = readFileSync(args.path, 'utf8');
      if (args.path.endsWith('/apps/web/src/platform-scheduled-tasks.ts')) source = source.replace('for (const task of defaultPlatformScheduledTasks()) merged.set(task.id, task);', '// Standalone edition displays only jobs registered by this running instance.');
      if (/\/apps\/web\/src\/artifact(?:s|-products)\.ts$/.test(args.path)) source = transformArtifactRegistry(source, args.path);
      // Preserve every resource's original directory without embedding the build machine's absolute path.
      const resource = '../layout/' + relative(repo, args.path).split(sep).join('/');
      source = source.replace(/import\.meta\.url/g, `new URL(${JSON.stringify(resource)}, import.meta.url).href`);
      return { contents: anonymize(source, relative(repo, args.path).split(sep).join('/')), loader: 'ts', resolveDir: dirname(args.path) };
    });
  } };

  mkdirSync(join(output, 'bundle'), { recursive: true });
  const result = await build({ entryPoints: [join(repo, 'apps/homebrew/src/core-web.ts')], outfile: join(output, 'bundle/core.mjs'), bundle: true, platform: 'node', format: 'esm', banner: { js: 'import { createRequire as __coreRequire } from \"node:module\"; const require = __coreRequire(import.meta.url);' }, target: 'node24', packages: 'external', plugins: [plugin], external: [], metafile: true,
    // Workspace packages must be compiled; external npm dependencies are copied below.
    alias: Object.fromEntries(readdirSync(join(repo, 'packages')).filter(name => existsSync(join(repo, 'packages', name, 'package.json'))).map(name => [JSON.parse(readFileSync(join(repo, 'packages', name, 'package.json'), 'utf8')).name, join(repo, 'packages', name, 'src/index.ts')]))
  });
  writeFileSync(join(output, 'bundle/core.mjs'), anonymize(readFileSync(join(output, 'bundle/core.mjs'), 'utf8')));
  for (const name of readdirSync(join(repo, 'packages')).filter(name => existsSync(join(repo, 'packages', name, 'package.json')))) {
    const source = join(repo, 'packages', name); const destination = join(output, 'layout/packages', name);
    for (const dir of ['src', 'schemas', 'config']) if (existsSync(join(source, dir))) cpSync(join(source, dir), join(destination, dir), {
      recursive: true, filter: path => isPackageResource(relative(join(repo, 'packages'), path).split(sep).join('/'), lstatSync(path).isDirectory())
    });
  }
  // Runtime resource sources use direct relative workspace imports, never global workspace links.
  const rewrite = dir => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, entry.name); if (entry.isDirectory()) rewrite(path); else if (/\.[cm]?[jt]s$/.test(entry.name)) { let source = readFileSync(path, 'utf8'); source = source.replace(/(["'])@pi-agent\/([a-z-]+)\1/g, (_all, quote, name) => { let rel = relative(dirname(path), join(output, 'layout/packages', name, 'src/index.js')).split(sep).join('/'); if (!rel.startsWith('.')) rel = './' + rel; return quote + rel + quote; }); writeFileSync(path, anonymize(source, relative(join(output, 'layout'), path).split(sep).join('/'))); } } };
  rewrite(join(output, 'layout/packages'));
  // The installed runtime lives inside the user's Applications folder, which Seatbelt otherwise
  // treats as private HOME content. Grant the shipped code and Node executable read access only.
  const boundaryFile = join(output, 'layout/packages/pi-runtime/src/pi-boundary.ts');
  let boundarySource = readFileSync(boundaryFile, 'utf8');
  for (const field of ['runtimeReadable: [root,', 'commandReadRoots: [root,']) {
    if (!boundarySource.includes(field)) throw Error('Pi 安装代码的只读边界装配点已变化，请更新打包适配');
    boundarySource = boundarySource.replace(field, field.replace('[root,', '[fileURLToPath(new URL("../../../../", import.meta.url)), process.execPath, root,'));
  }
  writeFileSync(boundaryFile, boundarySource);
  mkdirSync(join(output, 'layout/scripts'), { recursive: true });
  cpSync(join(repo, 'scripts/runtime-record.mjs'), join(output, 'layout/scripts/runtime-record.mjs'));
  buildAssets(repo, output, anonymize);
  return result;
}

export function buildAssets(repo, output, anonymize = text => text) {
  const pub = join(output, 'layout/apps/web/public'); mkdirSync(pub, { recursive: true });
  cpSync(join(repo, 'apps/web/public'), pub, { recursive: true, filter: path =>
    isPublicResource(relative(repo, path).split(sep).join('/'), lstatSync(path).isDirectory())
  });
  for (const id of PUBLIC_SAMPLE_IDS) {
    const source = join(repo, 'apps', id), destination = join(output, 'layout/apps', id);
    const tokenFile = join(source, '.design/design-tokens.css');
    const tokens = existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8') : '';
    const copyRuntime = (directory, rel = '') => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const name = rel ? rel + '/' + entry.name : entry.name;
        if (entry.isDirectory() && isPublicResource('apps/' + id + '/' + name, true)) copyRuntime(join(directory, entry.name), name);
        else if (entry.isFile() && isPublicResource('apps/' + id + '/' + name)) {
          const target = join(destination, name); mkdirSync(dirname(target), { recursive: true });
          if (/\.(?:js|html|css|svg|webmanifest)$/.test(name)) writeFileSync(target, anonymize(genericSampleText(transformSampleAsset(name, readFileSync(join(source, name), 'utf8'), tokens)), 'apps/' + id + '/' + name));
          else cpSync(join(source, name), target);
        }
      }
    };
    copyRuntime(source);
    if (!existsSync(join(destination, 'index.html'))) throw Error(`示例缺少入口：${id}`);
  }
  let index = readFileSync(join(pub, 'index.html'), 'utf8');
  index = transformIndexHtml(index);
  writeFileSync(join(pub, 'index.html'), index);
  for (const name of readdirSync(pub)) {
    const file = join(pub, name);
    if (/\.(?:js|css|html|json|svg|webmanifest)$/.test(name) && lstatSync(file).isFile()) writeFileSync(file, anonymize(readFileSync(file, 'utf8'), 'apps/web/public/' + name));
  }
  index = readFileSync(join(pub, 'index.html'), 'utf8');
  let runtimeJs = readFileSync(join(pub, 'runtime.js'), 'utf8');
  runtimeJs = runtimeJs.replace('lastKind : "codex"', 'lastKind : "pi"').replace('worktree: true };', 'worktree: false };').replace('ui.rt.workspace = saved.length <= 8192 ? saved : "";', 'ui.rt.workspace = saved && saved.length <= 8192 ? saved : (ui.rt.settings?.workspaceRoots?.[0] || "");');
  writeFileSync(join(pub, 'runtime.js'), runtimeJs);
  const artifactsUi = join(pub, 'artifacts.js');
  writeFileSync(artifactsUi, readFileSync(artifactsUi, 'utf8').replace('if (!(data.categories || []).length && !(data.items || []).length) return [];', '// Keep the user collection and its empty-state guidance visible in the core edition.'));
  // Recompute query hashes after edition-specific asset transformations.
  index = index.replace(/((?:src|href)="\/([^"?]+))\?v=[a-f0-9]+/g, (all, prefix, asset) => {
    const file = join(pub, asset);
    return existsSync(file) && lstatSync(file).isFile() ? prefix + '?v=' + createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 12) : all;
  });
  writeFileSync(join(pub, 'index.html'), index);
}
