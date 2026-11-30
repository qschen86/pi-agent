// 【仅维护者使用，不随公开源码包发布】把候选构建产物放到 GitHub Release。
// 两类去处：应用附件进草稿 Release（公开由人确认），图像库对应源码进「按库版本固定」的对应源码 Release。
// 幂等：同名附件 SHA256 一致就跳过，断点续传只是重跑；失败时给出 gh 的真实原因。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIBRARY_PREFIX = 'image-library-sources-';

export const imageAssetOf = version => `pi-agent-${version}-image-library-sources.tar.gz`;
export const assetsOf = version => [
  `pi-agent-${version}-macos-arm64.tar.gz`, `pi-agent-${version}-source.tar.gz`,
  imageAssetOf(version), 'pi-agent.rb', 'INSTALL.md', 'SHA256SUMS'
];
export const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

/** SHA256SUMS 的「哈希  文件名」清单；上传前的自检和上传后的核对都用它。 */
export function parseSums(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match) out[match[2]] = match[1];
  }
  return out;
}

/** 图像库版本指纹：只取决于对应源码的文件与哈希，与打包时间无关，所以能跨发行复用同一份附件。 */
export function fingerprintOf(receipt) {
  const lines = [...receipt.sources].sort((a, b) => a.file.localeCompare(b.file)).map(item => `${item.file} ${item.sha256}`);
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 12);
}

export function readReceipt(assets, version) {
  const archive = join(assets, imageAssetOf(version));
  const text = execFileSync('/usr/bin/tar', ['-xzOf', archive, './source-receipt.json'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(text);
}

/**
 * 发行包的许可说明自己说了对应源码该放哪里：写的是「同一 GitHub Release」就还得随包放，
 * 已经是「同仓库发行渠道」的版本才能只放固定 Release。文案与事实不能对不上。
 */
export function sourcesTravelWithApp(assets, version) {
  const payload = join(assets, `pi-agent-${version}-macos-arm64.tar.gz`);
  const notice = execFileSync('/usr/bin/tar', ['-xzOf', payload, './THIRD-PARTY-NOTICES.md'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return notice.includes('同一 GitHub Release');
}

function gh(args) {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 1_200_000, env: { ...process.env, GH_PROMPT_DISABLED: '1' }, maxBuffer: 8 * 1024 * 1024 });
  } catch (error) {
    const detail = String(error.stderr ?? '').trim().split('\n').filter(Boolean).slice(-2).join(' | ');
    throw Error(`gh ${args.slice(0, 3).join(' ')} 失败：${(detail || String(error.message).split('\n')[0]).slice(0, 300)}`);
  }
}

/** 读一个 Release；不存在返回 null（第一次上传就是这种情况）。 */
function release(repository, tag) {
  try {
    return JSON.parse(gh(['release', 'view', tag, '-R', repository, '--json', 'isDraft,assets']));
  } catch (error) {
    if (/not found|Not Found|HTTP 404/i.test(String(error.message))) return null;
    throw error;
  }
}

/** 保证 Release 存在；不动已有 Release 的公开状态（公开过就只核对，不重改）。 */
function ensure(repository, tag, { commit, title, notes, draft }) {
  const existing = release(repository, tag);
  if (existing) return existing;
  gh(['release', 'create', tag, '-R', repository, '--target', commit, '--title', title, '--notes', notes,
    ...(draft ? ['--draft'] : []), '--latest=false']);
  const created = release(repository, tag);
  if (!created) throw Error(`${tag} 创建后仍然读不到`);
  return created;
}

function upload(repository, tag, file, current) {
  const hash = digest(file), name = basename(file);
  if (current.assets.find(asset => asset.name === name)?.digest === `sha256:${hash}`) return false;
  gh(['release', 'upload', tag, file, '-R', repository, '--clobber']);
  return true;
}

function assertAssets(repository, tag, expected, { draft }) {
  const current = release(repository, tag);
  if (!current) throw Error(`${tag} 上传后仍然读不到`);
  if (current.isDraft !== draft) throw Error(`${tag} 的草稿状态与预期不符`);
  for (const [name, hash] of Object.entries(expected)) {
    if (current.assets.find(asset => asset.name === name)?.digest !== `sha256:${hash}`) throw Error(`${tag} 的附件 ${name} 与验收产物不一致`);
  }
  return current;
}

/**
 * 放置附件。返回应用 Release 的下一步所需信息：对应源码地址，以及这次真正上传 / 跳过的附件。
 * 图像库对应源码按库版本固定 Release（image-library-sources-<指纹>），库版本不变就不再放大副本。
 */
export function attach({ repository, tag, version, commit, assets }) {
  const dir = resolve(assets);
  const expected = parseSums(readFileSync(join(dir, 'SHA256SUMS'), 'utf8'));
  const files = assetsOf(version);
  for (const file of files.filter(item => item !== 'SHA256SUMS')) {
    if (expected[file] !== digest(join(dir, file))) throw Error(`候选附件 ${file} 与 SHA256SUMS 不一致`);
  }
  const image = imageAssetOf(version);
  // SHA256SUMS 不列自己，其余附件必须与清单一致。
  const hashes = Object.fromEntries(files.map(file => [file, expected[file] ?? digest(join(dir, file))]));
  // 发行包自己的许可说明写的是「同一 GitHub Release」时，对应源码只能随包放，这次不去建固定 Release。
  const legacy = sourcesTravelWithApp(dir, version);
  const url = (tag) => `https://github.com/${repository}/releases/download/${tag}/${image}`;
  const uploaded = [], skipped = [];

  const libraryTag = legacy ? undefined : `${LIBRARY_PREFIX}${fingerprintOf(readReceipt(dir, version))}`;
  if (libraryTag) {
    const library = ensure(repository, libraryTag, { commit, draft: false, title: `图像库对应源码 ${libraryTag.slice(LIBRARY_PREFIX.length)}`,
      notes: `pi-agent 内置图像库（sharp-libvips）的对应源码、补丁与构建配方。按库版本固定，各发行版本共用。\n\nSHA256：${hashes[image]}` });
    (upload(repository, libraryTag, join(dir, image), library) ? uploaded : skipped).push(image);
    assertAssets(repository, libraryTag, { [image]: hashes[image] }, { draft: false });
  }

  const appFiles = legacy ? files : files.filter(file => file !== image);
  const app = ensure(repository, tag, { commit, draft: true, title: `pi-agent ${version}`, notes: '发布准备中：附件已就位，等人工确认后公开。' });
  // 已经公开过的 Release 只核对附件，不再重传也不能再改。
  for (const file of app.isDraft ? appFiles : []) {
    const current = release(repository, tag);
    if (!current) throw Error(`${tag} 创建后仍然读不到`);
    (upload(repository, tag, join(dir, file), current) ? uploaded : skipped).push(file);
  }
  if (!app.isDraft) skipped.push(...appFiles);
  const current = assertAssets(repository, tag, Object.fromEntries(appFiles.map(file => [file, hashes[file]])), { draft: app.isDraft });

  return { tag, libraryTag, version, draft: current.isDraft, uploaded, skipped,
    libraryUrl: url(libraryTag ?? tag) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = {};
  const allowed = new Set(['repository', 'tag', 'version', 'commit', 'assets']);
  const argv = process.argv.slice(2);
  try {
    for (let index = 0; index < argv.length; index += 2) {
      const key = argv[index].replace(/^--/, '');
      if (!allowed.has(key)) throw Error(`未知参数 --${key}`);
      options[key] = argv[index + 1];
    }
    for (const key of allowed) if (!options[key]) throw Error(`缺少 --${key}`);
    process.stdout.write(JSON.stringify(attach(options)) + '\n');
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
