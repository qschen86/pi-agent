import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { directories, isInstallerResource, isLicenseResource, isPackageResource, isPublicResource, isPublicSourceFile } from '../../../scripts/lib/homebrew-resources.mjs';
import { sensitivePath } from './release-safety.mjs';
import { CORE_COMPONENTS } from './initialization.mjs';

const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const excluded = /(^|\/)(?:\.git|\.DS_Store|\.diagnostics|\.platform-browser|test|tests|evidence|instance|self-mod)(\/|$)/i;
const rootFiles = new Set([
  'distribution.json', 'main.mjs', 'package.json', 'runtime-locations.json', 'build-inputs.json',
  'source.tar.gz', 'INSTALL.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'third-party-packages.json',
  'bin/node', 'bin/pi', 'bin/pi-runtime', 'bundle/core.mjs', 'layout/scripts/runtime-record.mjs'
]);
const rootDirs = new Set(['bin', 'bundle', 'layout', 'layout/scripts', 'layout/packages', 'licenses', 'node_modules']);
// These files implement authentication in the pinned SDK. Do not allow arbitrary files in credentials/.
const sdkSource = /^node_modules\/@anthropic-ai\/sdk\/(?:src\/)?lib\/credentials\/(?:credential-chain|identity-token|oidc-federation|token-cache|types|user-oauth)(?:\.d)?\.[cm]?[jt]s$/;
const sdkDirectory = /^node_modules\/@anthropic-ai\/sdk\/(?:src\/)?lib\/credentials$/;

function allowed(path, directory) {
  if ((directory ? rootDirs : rootFiles).has(path)) return true;
  if (path.startsWith('layout/packages/')) return isPackageResource(path.slice('layout/packages/'.length), directory);
  if (path.startsWith('layout/')) return isPublicResource(path.slice('layout/'.length), directory);
  if (path.startsWith('licenses/')) return isLicenseResource(path.slice('licenses/'.length), directory);
  return isInstallerResource(path, directory);
}

// Inspect without extracting. A valid digest for the outer archive cannot authorize its contents.
function validateSourceArchive(archive, files) {
  const tar = (...args) => execFileSync('/usr/bin/tar', args, {
    encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 ** 2, stdio: ['ignore', 'pipe', 'pipe']
  });
  const names = tar('-tzf', archive).trimEnd().split('\n');
  const entries = tar('-tvzf', archive).trimEnd().split('\n');
  const seen = new Set();
  const folders = [];
  const sources = [];
  let index;
  if (entries.length !== names.length) throw Error('源码包目录无效');
  for (const [i, name] of names.entries()) {
    const path = name.replace(/^\.\//, '').replace(/\/$/, '');
    const type = entries[i][0];
    if (type === 'd' && !path && name === './') continue;
    if (!['d', '-'].includes(type) || path.includes('\\') || path.split('/').some(p => !p || p.startsWith('.')) ||
        sensitivePath.test(path) || seen.has(path)) throw Error('源码包条目无效');
    seen.add(path);
    if (type === 'd') { folders.push(path); continue; }
    if (path === 'source-resources.json') index = name;
    else if (path !== 'README.md' && !isPublicSourceFile(path)) throw Error('源码包包含未登记的文件');
    sources.push(path);
  }
  if (!index) throw Error('源码包缺少资源索引');
  const reused = JSON.parse(tar('-xOzf', archive, index));
  if (!reused || typeof reused !== 'object' || Array.isArray(reused)) throw Error('源码包资源索引无效');
  for (const [path, sha] of Object.entries(reused)) {
    if (!/^(apps|packages)\//.test(path) || !isPublicSourceFile(path) || seen.has(path) ||
        files['layout/' + path] !== sha) throw Error('源码包复用资源未登记或校验失败');
    sources.push(path);
  }
  const parents = directories(sources);
  if (folders.some(dir => !parents.has(dir))) throw Error('源码包包含未登记的目录');
}

/** The packager consumes an explicitly prepared core payload, never the operator's HOME or whole checkout. */
export function validatePayload(payloadDir) {
  payloadDir = resolve(payloadDir);
  const marker = join(payloadDir, 'distribution.json');
  if (!existsSync(marker) || lstatSync(marker).isSymbolicLink() || lstatSync(marker).size > 8 * 1024 ** 2) throw Error('缺少有效的基础版载荷清单');
  const manifest = JSON.parse(readFileSync(marker, 'utf8'));
  if (manifest.schema !== 1 || manifest.edition !== 'mac-local-core' || manifest.arch !== 'arm64' || manifest.entry !== 'main.mjs' || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(manifest.version ?? '')) throw Error('载荷版本、架构或入口无效');
  if (!Array.isArray(manifest.components) || [...manifest.components].sort().join(',') !== [...CORE_COMPONENTS].sort().join(',')) throw Error('基础组件清单不匹配');
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files) || !Object.hasOwn(manifest.files, manifest.entry)) throw Error('载荷必须包含真实的 main.mjs 入口');
  const actual = new Set();
  const dependencyRoots = new Set();
  const inventory = 'third-party-packages.json';
  if (Object.hasOwn(manifest.files, inventory)) {
    const file = join(payloadDir, inventory);
    if (!lstatSync(file).isFile() || digest(file) !== manifest.files[inventory]) throw Error('依赖清单无效');
    const catalog = JSON.parse(readFileSync(file, 'utf8'));
    if (catalog?.schema !== 1 || !Array.isArray(catalog.packages)) throw Error('依赖清单无效');
    for (const pkg of catalog.packages) {
      const parts = typeof pkg?.path === 'string' ? pkg.path.split('node_modules/') : [];
      if (parts.shift() !== '' || parts.at(-1) !== pkg.name || !/^(?:@[\w.-]+\/)?[\w.-]+$/.test(pkg.name) ||
          !Object.hasOwn(manifest.files, pkg.path + '/package.json')) throw Error('依赖路径无效');
      dependencyRoots.add(pkg.path);
    }
  }
  const walk = (dir, prefix = '') => {
    for (const name of readdirSync(dir)) {
      const rel = prefix + name; const path = join(dir, name); const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw Error(`载荷不得包含符号链接：${rel}`);
      const dependency = rel.startsWith('node_modules/');
      const sdkCode = stat.isDirectory() ? sdkDirectory.test(rel) : sdkSource.test(rel);
      if (excluded.test(rel) || (sensitivePath.test(rel) && !sdkCode)) throw Error('载荷包含排除项');
      if (dependency) {
        // Check each package root as the walk enters it, including npm's nested dependencies.
        const tail = rel.slice(rel.lastIndexOf('node_modules/') + 'node_modules/'.length);
        if (/^@[^/]+$/.test(tail)) {
          if (!stat.isDirectory()) throw Error('载荷包含排除项');
        } else if (/^(?:@[^/]+\/)?[^/]+$/.test(tail) && (!stat.isDirectory() || !dependencyRoots.has(rel))) {
          throw Error('载荷包含排除项或未登记的依赖');
        }
      } else if (!allowed(rel, stat.isDirectory())) {
        throw Error('载荷包含排除项或未登记的资源');
      }
      if (stat.isDirectory()) walk(path, rel + '/');
      else if (stat.isFile()) { if (rel !== 'distribution.json') actual.add(rel); }
      else throw Error(`载荷包含特殊文件：${rel}`);
    }
  };
  walk(payloadDir);
  for (const [path, hash] of Object.entries(manifest.files)) {
    if (isAbsolute(path) || path.split('/').some(part => !part || part === '.' || part === '..') || path.includes('\\') || !/^[a-f0-9]{64}$/.test(hash) || !actual.delete(path)) throw Error('文件清单无效或文件缺失');
    if (digest(join(payloadDir, path)) !== hash) throw Error(`载荷字节校验失败：${path}`);
  }
  if (actual.size) throw Error(`载荷存在未登记文件：${[...actual].slice(0, 3).join(', ')}`);
  if (Object.hasOwn(manifest.files, 'source.tar.gz')) validateSourceArchive(join(payloadDir, 'source.tar.gz'), manifest.files);
  return manifest;
}
