// Paths are relative to the source tree. The package manifest can attest bytes,
// but it cannot decide which applications or static files ship.
import { shippedApps } from '../../apps/web/src/app-manifest.mjs';
import { PUBLIC_SCRIPTS } from './public-source-scripts.mjs';

const shipped = shippedApps('homebrew');
const web = [
  ...shipped.flatMap(app => app.assets),
  'index.html', 'offline.html', 'manifest.webmanifest', 'apple-touch-icon.png', 'favicon.svg',
  'icons/app-icon.svg', 'icons/app-icon-mark.svg', 'icons/app-icon-maskable.svg',
  'icons/heji-logo-dark.png', 'icons/heji-logo-light.png', 'icons/pi-check.svg', 'icons/pi-cross.svg', 'icons/rt-robot.svg',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-mark-192.png', 'icons/icon-mark-512.png', 'icons/icon-maskable-512.png',
  'logos/NOTICE.md', ...['claude', 'claudecode', 'codex', 'codexmark', 'deepseek', 'doubao', 'gemini', 'kimi',
    'openai', 'qoder', 'qoderapp', 'qwen', 'zhipu'].map(name => 'logos/' + name + '.svg'),
  'vendor/html-to-image.js', 'vendor/html-to-image.LICENSE', 'vendor/NOTICE.md',
  'a2ui-spike/index.html', 'a2ui-spike/entry.js', 'a2ui-spike/official.generated.js'
];

const sampleScripts = {
  'challenge-island': ['api', 'card', 'core', 'font-cover', 'fx', 'icon', 'mascot', 'photo', 'poem', 'store'],
  'word-detective': ['content', 'fx', 'mascot', 'rules', 'store'],
  'ring-toss': ['haptics', 'physics', 'prizes', 'renderer']
};
export const PUBLIC_SAMPLE_IDS = Object.freeze(Object.keys(sampleScripts));
const artifacts = new Set(shipped.flatMap(app => app.artifacts ?? []));
const resources = new Set(web.map(name => 'apps/web/public/' + name));
for (const id of PUBLIC_SAMPLE_IDS) {
  if (!artifacts.has(id)) throw Error('示例未在公开版应用清单中登记');
  const prefix = 'apps/' + id + '/';
  for (const name of ['index.html', 'styles.css', 'manifest.webmanifest', 'sw.js', 'icon.svg']) resources.add(prefix + name);
  for (const name of ['app', 'audio', 'capsule', 'i18n', 'i18n-en', 'register-sw', ...sampleScripts[id]]) {
    resources.add(prefix + 'js/' + name + '.js');
  }
}
for (const name of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'fonts/LICENSE.md']) {
  resources.add('apps/challenge-island/' + name);
}
for (const font of ['brush', 'cao', 'kai', 'kids', 'longcang', 'zhimang', 'zhuanshu']) {
  for (const suffix of ['', '-card']) resources.add('apps/challenge-island/fonts/' + font + suffix + '.woff2');
}

const installer = new Set([
  'web/setup.js', 'web/setup.html', 'web/setup.css', 'web/setup-brand.png', 'web/setup-brand-dark.png',
  'runtime-manifests/regions.json', 'runtime-manifests/antigravity/manifest.json',
  'runtime-manifests/claude-code/package.json', 'runtime-manifests/claude-code/package-lock.json',
  'runtime-manifests/codex/package.json', 'runtime-manifests/codex/package-lock.json',
  'src/native-model-port.ts',
  ...['acceptance', 'cli', 'formula', 'html-preview', 'initialization', 'local-service', 'model-check', 'network-host',
    'optional-installer', 'payload', 'preflight', 'preview-storage', 'release-evidence', 'release-safety', 'runtime-network-gate',
    'runtime-network-probe', 'self-mod', 'self-mod-gates', 'self-mod-smoke', 'service-control', 'workspace-repo'].map(name => 'src/' + name + '.mjs'),
  ...['network-host', 'optional-installer', 'release-evidence', 'release-safety', 'runtime-network-gate'].map(name => 'src/' + name + '.d.mts')
].map(name => 'apps/homebrew/' + name));

export function directories(files) {
  const dirs = new Set();
  for (const file of files) {
    for (let i = file.indexOf('/'); i !== -1; i = file.indexOf('/', i + 1)) dirs.add(file.slice(0, i));
  }
  return dirs;
}
const resourceDirs = directories(resources);
const installerDirs = directories(installer);
export const isPublicResource = (path, directory = false) => (directory ? resourceDirs : resources).has(path);
export const isInstallerResource = (path, directory = false) => (directory ? installerDirs : installer).has(path);

const licenses = new Set([
  'image-library-sources.json', 'npm-supplemental-provenance.json', 'provenance.json',
  'GPL-3.0.txt', 'LGPL-3.0.txt', 'MPL-2.0.txt', 'sharp-libvips-1.2.4-NOTICES.md', 'sharp-libvips-1.2.4-versions.properties',
  ...['Pi-1.2.0', 'aws-sdk', 'data-uri-to-buffer', 'http_ece', 'lobe-icons', 'node-datachannel-0.33.6', 'npmcli-agent',
    'proxy-agent-negotiate', 'sigstore-verify', 'spdx-exceptions', 'spdx-license-ids', 'standardwebhooks'].map(name => name + '-LICENSE'),
  ...['LICENSE', 'build.sh', 'build/posix.sh', 'platforms/darwin-arm64v8/meson.ini', 'versions.properties']
    .map(name => 'sharp-libvips-build/' + name)
]);
const licenseDirs = directories(licenses);
export function isLicenseResource(path, directory) {
  if (directory) return licenseDirs.has(path) || path === 'image-library';
  return licenses.has(path) || path === 'image-library-source-receipt.json' ||
    /^image-library\/\d{2}-[a-f0-9]{10}-(?:LICEN[CS]E|COPYING|COPYRIGHT|NOTICE|FTL\.TXT)[\w.-]*$/i.test(path);
}

const privateDirectory = /(^|\/)(?:instance|self-mod|credentials|data|backups?)(\/|$)/i;
const packages = new Set(['adapter-pi', 'broker-transport', 'capability-gateway', 'domain', 'model-port', 'pi-runtime',
  'privacy-guard', 'remote-link', 'runtime-contracts', 'runtime-memory', 'runtime-sessions', 'schemas', 'web-research']);
export function isPackageResource(path, directory) {
  const [pkg, ...parts] = path.split('/');
  if (!packages.has(pkg) || privateDirectory.test(path)) return false;
  const sub = parts.join('/');
  if (directory) return !sub || /^(?:src(?:\/[\w-]+)*|schemas|config)$/.test(sub);
  return /^src\/(?:[\w-]+\/)*[\w.-]+\.(?:ts|mts|mjs)$/.test(sub) ||
    /^schemas\/[\w.-]+\.schema\.json$/.test(sub) || /^config\/[\w.-]+\.example\.json$/.test(sub);
}

// Both source export paths must exclude instance files, even inside an approved app.
const sourceFiles = new Set(['LICENSE', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.base.json', ...PUBLIC_SCRIPTS]);
export const workspaceManifests = ['apps/web/package.json', 'apps/mobile-web/package.json', 'apps/relay/package.json'];
export function isPublicSourceFile(file) {
  if (privateDirectory.test(file) || file.split('/').some(part => part.startsWith('.') || part === 'node_modules')) return false;
  if (file.startsWith('apps/')) {
    if (isPublicResource(file) || isInstallerResource(file)) return true;
    // Only workspace manifests referenced by the public npm lock, never arbitrary app directories.
    if (workspaceManifests.includes(file)) return true;
    if (file.startsWith('apps/homebrew/licenses/')) return licenses.has(file.slice('apps/homebrew/licenses/'.length));
    return /^apps\/homebrew\/(?:src\/core-web\.ts|README\.md|build-inputs\.json|test\/[a-z0-9-]+\.test\.(?:ts|mjs))$/.test(file) ||
      /^apps\/web\/src\/(?:.+\.(?:ts|mts|mjs)|memory\/architecture\/versions\/v\d+\.json)$/.test(file);
  }
  if (file.startsWith('packages/')) {
    const [, pkg, ...parts] = file.split('/');
    if (!packages.has(pkg)) return false;
    return isPackageResource(file.slice('packages/'.length), false) ||
      /^(?:package\.json|README\.md|test\/.+\.(?:ts|mjs|mts|md|ts\.txt)|bin\/[\w-]+\.mjs|distribution\/package(?:-lock)?\.json)$/.test(parts.join('/')) ||
      file === 'packages/remote-link/test/golden-vectors.json' || /^packages\/schemas\/fixtures\/.+\.json$/.test(file);
  }
  return sourceFiles.has(file);
}
