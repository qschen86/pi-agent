#!/usr/bin/env node
// 设计 harness 变更日志门禁：规范性核心文件相对 main 有改动，就必须在 docs/design/CHANGELOG.md 新增条目，且条目的「文件」覆盖这些改动。
//   node scripts/design-changelog.mjs            检查：缺日志退出 1，列出缺哪些文件
//   node scripts/design-changelog.mjs --json     机器可读
//   node scripts/design-changelog.mjs --base <ref>  指定对比基线（默认 main 与 HEAD 的共同祖先）
//   node scripts/design-changelog.mjs --head <ref> --cwd <仓库>  检查某个提交而不是工作区（部署集成候选用：不执行候选里的脚本）
//   node scripts/design-changelog.mjs compile [--cwd <工作区>] [--json]  把 docs/design/changelog.d/ 下的片段合并进 CHANGELOG.md 并编号（部署集成时由宿主执行，会话不用跑）
// 写法：一条改动一个小文件，放在 docs/design/changelog.d/<任意名>.md，不写版本号，只写「级别」；上线时宿主按上线顺序编号并合并进 CHANGELOG.md。
// 这样多个会话同时改规范不会再在 CHANGELOG.md 顶部互相冲突，也不用为了「版本号要比 main 高」反复顺延。直接往 CHANGELOG.md 加带版本号条目的旧写法仍然接受。
// 只监控「规范性」文件；棘轮基线、变量快照、子应用样式、测试文件天天因别的需求变动，不监控。主样式表只看 TOKENS 区段。
// 版本号：每条日志标题带 `vX.Y.Z`，最上面一条的版本就是设计 harness 的当前版本。大版本 = 增删原则或分层结构变了；小版本 = 新增 / 修改一条规则；补丁 = 工具、文案、修复，规则不变。
// main 上已有带版本的条目后，新增条目必须带版本且最高版本要超过 main 上的最高版本。
// 还在用旧写法的分支各自在顶部加条目、版本号会撞车：部署登记变基和守候进程集成时由宿主按条目合并并顺延版本号（mergeChangelog）兜底，
// 不用为了「别人先上线了一条」回来改号。新改动一律写片段。
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CHANGELOG = 'docs/design/CHANGELOG.md';
export const TOKENS_FILE = 'apps/web/public/styles.css';
/** 变更日志片段目录：一条改动一个 .md（README.md 是说明，不算片段） */
export const FRAGMENTS_DIR = 'docs/design/changelog.d';
export const isFragmentPath = (file) => file.startsWith(`${FRAGMENTS_DIR}/`) && file.endsWith('.md') && file.split('/').length === 4 && !file.endsWith('/README.md');
export const WATCHED = [
  'docs/design/README.md', 'docs/design/ui-principles.md', 'docs/design/platform-baseline.md',
  'docs/design/patterns/global-navigation.md', 'docs/design/patterns/in-page-tabs.md',
  'docs/design/patterns/input-sheet.md', 'docs/design/patterns/message-and-collapse.md',
  'skills/platform/ui-design-refinement/SKILL.md', 'skills/platform/ui-design-refinement/scripts/style.mjs',
  'skills/platform/ui-design-refinement/targets.json',
  'skills/platform/ui-design-refinement/references/deep-inspection.md',
  'skills/platform/ui-design-refinement/scripts/inspection-plan.mjs',
  'skills/platform/ui-design-refinement/scripts/lib/page-probe.mjs',
  'skills/platform/ui-design-refinement/scripts/generate-report.mjs',
  'skills/platform/ui-design-refinement/scripts/validate-report.mjs',
  'skills/platform/ui-design-refinement/scripts/lib/render-html.mjs',
  'skills/platform/ui-design-refinement/schemas/ui-skill-result.schema.json',
  'skills/platform/ui-design-refinement/references/review-and-deliver.md',
  'docs/design/components/README.md', 'docs/design/components/navigation.md',
  'docs/design/components/surfaces.md', 'docs/design/components/controls.md', 'docs/design/components/feedback.md',
  'docs/design/standard-pages.md',
  'docs/requirements/self-heal/ui-rulings.md',
  'scripts/design-ratchet.mjs', 'scripts/design-review.mjs', 'scripts/design-migrate.mjs', 'scripts/design-changelog.mjs',
  // DESIGN.md 交换视图的生成器与语义映射（v2.3.4）：改判据或映射都要留日志
  'scripts/design-md.mjs', 'scripts/lib/design-md.mjs', 'apps/web/.design/token-map.json',
  // DESIGN.md → CSS token 适配器与新应用初始化（v2.5.0）：命名、注入防护、起步版底线一变，已生成的应用就要重新生成
  'scripts/lib/design-md-css.mjs', 'scripts/lib/design-starter.mjs', 'scripts/design-init.mjs',
  // revision 表与生效指针（v2.3.5）：不可变存档、原子切换、乐观并发
  'scripts/design-revisions.mjs', 'scripts/lib/design-revisions.mjs',
  // 按应用独立基线（v2.3.7）：基线拆到每个应用、可绑定生效合同（revision + digest）
  'scripts/design-baseline.mjs', 'scripts/lib/design-baseline.mjs',
  // 发布门禁证据与候选指纹（v2.3.9）：判据、指纹闭包、台账格式一变，历史证据就不可比了
  'scripts/design-evidence.mjs', 'scripts/lib/design-evidence.mjs',
  // 部署前的界面检查（v2.28.0）：什么拦、什么只记成部分验证，沿用哪些已有结果，都由这里决定
  'scripts/design-ui-gate.mjs',
  // runtime 侧读取生效合同的解析与注入（v2.3.6）：注入哪一版、token 入口、组件索引都由这里决定
  'packages/runtime-sessions/src/design-context.ts', 'packages/runtime-sessions/src/design-drift.ts',
  // 交付前自动打磨 L1 的浏览器端，以及放行它截图的那条白名单（v4.26）：谁改了它们都要留日志
  'scripts/design-polish.mjs', 'scripts/design-polish-gate.mjs', 'scripts/design-polish-targets.mjs', 'scripts/ui-evidence.mjs', 'scripts/lib/ui-change.mjs', 'packages/pi-runtime/src/screenshot-policy.mjs',
  TOKENS_FILE
];

/** 主样式表里 TOKENS:BEGIN…TOKENS:END 之间的文本；找不到返回整份文本，保证不漏判。 */
export function tokensBlock(css) {
  const a = css.indexOf('TOKENS:BEGIN'), b = css.indexOf('TOKENS:END');
  return a >= 0 && b > a ? css.slice(a, b) : css;
}

/** 解析日志：每条 `## vX.Y.Z · 日期 · 标题`（版本号可缺，老条目没有），下面 `- 文件：`…``、`- 为什么：`、`- 依据：`。 */
export function parseChangelog(text) {
  return text.split(/^## (?=(?:v\d+\.\d+\.\d+ · )?\d{4}-\d{2}-\d{2} · )/m).slice(1).map(block => {
    const head = /^(?:(v\d+\.\d+\.\d+) · )?(\d{4}-\d{2}-\d{2}) · (.+)$/m.exec(block);
    const field = name => new RegExp(`^- ${name}：(.+(?:\\n(?!- |## ).+)*)`, 'm').exec(block)?.[1].trim() ?? '';
    return { version: head?.[1] ?? '', date: head?.[2] ?? '', title: head?.[3].trim() ?? '', files: [...field('文件').matchAll(/`([^`\n]+)`/g)].map(m => m[1]), why: field('为什么'), source: field('依据') };
  });
}

/** `v1.2.3` → [1,2,3]；不是版本号返回 null。 */
export function parseVersion(v) {
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
/** 比较两个版本号字符串，a 大返回正数、相等 0、a 小返回负数。 */
export function compareVersion(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
/** 一组条目里最高的版本号；没有带版本的条目返回 null。 */
export function topVersion(entries) {
  return entries.map(e => e.version).filter(v => parseVersion(v)).reduce((a, b) => (a && compareVersion(a, b) >= 0 ? a : b), null);
}
/** 一组条目里最新的日期（YYYY-MM-DD 字典序最大）；没有条目返回空串。 */
function topDate(entries) {
  return entries.reduce((max, e) => (e.date && e.date > max ? e.date : max), '');
}
const LEVELS = [[/^(大版本|major)$/i, 0], [/^(小版本|minor)$/i, 1], [/^(补丁|patch)$/i, 2]];
/** 按级别给出下一个版本号：0 / 'major' 大版本，1 / 'minor' 小版本，其余（2 / 'patch'）补丁。片段编号和按条目合并的顺延共用。 */
export function bumpVersion(version, level) {
  const [a, b, c] = parseVersion(version) ?? [0, 0, 0];
  return level === 0 || level === 'major' ? `v${a + 1}.0.0` : level === 1 || level === 'minor' ? `v${a}.${b + 1}.0` : `v${a}.${b}.${c + 1}`;
}
/**
 * 解析一个片段：`## YYYY-MM-DD · 标题`（写了版本号也忽略，版本由上线时编），下面 `- 级别：补丁 / 小版本 / 大版本`（不写按补丁）、
 * `- 文件：`、`- 为什么：`、`- 依据：`。格式不对返回 { problem }。
 */
export function parseFragment(text) {
  const entries = parseChangelog(String(text ?? ''));
  if (entries.length !== 1 || !entries[0].date || !entries[0].title) return { problem: entries.length > 1 ? '一个片段只写一条' : '第一行写成「## YYYY-MM-DD · 标题」' };
  const raw = /^- 级别：\s*(.+?)\s*$/m.exec(text)?.[1] ?? '补丁';
  const level = LEVELS.find(([re]) => re.test(raw))?.[1];
  if (level === undefined) return { problem: `级别「${raw}」不认识，写 补丁 / 小版本 / 大版本` };
  const body = text.slice(text.search(/^## /m)).split('\n').slice(1).filter(line => !/^- 级别：/.test(line)).join('\n').trim();
  return { ...entries[0], version: '', level, body };
}
/**
 * 把片段合并进日志正文：按日期、文件名排序，依次在当前最高版本上按级别编号，新的在上面。
 * 片段隔天上线、期间日志顶部已有更新日期的条目时，顺延到不早于日志顶部日期，保证合并后仍按日期从新到旧。
 * @param {string} changelog @param {{name:string,text:string}[]} fragments
 * @returns {{text:string, compiled:{name:string,version:string,title:string}[]}} 片段格式不对时抛错（带文件名）
 */
export function compileFragments(changelog, fragments) {
  const parsed = fragments.map(f => ({ name: f.name, ...parseFragment(f.text) }));
  const bad = parsed.find(f => f.problem);
  if (bad) throw new Error(`设计变更日志片段格式不对：${bad.name}（${bad.problem}）`);
  parsed.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const existing = parseChangelog(changelog);
  let version = topVersion(existing) ?? 'v0.0.0', floorDate = topDate(existing);
  const blocks = [], compiled = [];
  for (const f of parsed) {
    version = bumpVersion(version, f.level);
    const date = floorDate && f.date < floorDate ? floorDate : f.date;
    floorDate = date;
    blocks.unshift(`## ${version} · ${date} · ${f.title}\n${f.body}\n`);
    compiled.push({ name: f.name, version, title: f.title });
  }
  if (!blocks.length) return { text: changelog, compiled };
  const at = changelog.search(/^## /m), head = at < 0 ? changelog.replace(/\s*$/, '\n\n') : changelog.slice(0, at), rest = at < 0 ? '' : changelog.slice(at);
  return { text: `${head}${blocks.join('\n')}${rest ? `\n${rest}` : ''}`, compiled };
}
/** 在工作区里合并片段：改写 CHANGELOG.md、删掉已合并的片段文件。没有片段时什么都不动。 */
export function compilePending(dir) {
  const folder = join(dir, FRAGMENTS_DIR);
  let names = [];
  try { names = readdirSync(folder).filter(name => isFragmentPath(`${FRAGMENTS_DIR}/${name}`)).sort(); } catch { /* 没有片段目录 */ }
  if (!names.length) return { compiled: [] };
  const file = join(dir, CHANGELOG);
  const { text, compiled } = compileFragments(readFileSync(file, 'utf8'), names.map(name => ({ name, text: readFileSync(join(folder, name), 'utf8') })));
  writeFileSync(file, text);
  for (const name of names) rmSync(join(folder, name));
  return { compiled };
}

/** 设计 harness 当前版本 = 日志里最高的版本号。 */
export function currentVersion(text) { return topVersion(parseChangelog(text)); }

const ENTRY_START = /^(?=## (?:v\d+\.\d+\.\d+ · )?\d{4}-\d{2}-\d{2} · )/m;
/** 把日志拆成「页头 + 条目原文」；条目原文再拆成版本号和其余部分，方便只换版本号、不动正文。 */
function splitChangelog(text) {
  const [preamble, ...raws] = text.split(ENTRY_START);
  const blocks = raws.map(raw => {
    const m = /^## (?:(v\d+\.\d+\.\d+) · )?((\d{4}-\d{2}-\d{2}) · (.*))/.exec(raw);
    return { version: m[1] ?? '', date: m[3], rest: raw.slice(m[0].length - m[2].length), key: `${m[3]}|${m[4].trim()}`, title: m[4].trim() };
  });
  return { preamble, blocks, byKey: new Map(blocks.map(b => [b.key, b])), unique: new Set(blocks.map(b => b.key)).size === blocks.length };
}
const entryText = (b) => `## ${b.version ? `${b.version} · ` : ''}${b.rest.endsWith('\n') ? b.rest : `${b.rest}\n`}`;

/**
 * 日志文件的三方合并（按条目，不按行）：两边各自在顶部加了条目，git 按行合并必然冲突，但意思上并不冲突。
 * ours = 已经在 main 上的一侧，theirs = 正要并进来的改动（会话分支）。
 * - theirs 新增的条目放最上面；版本号不比 ours 的最高版本高时，按它原来的级别（大 / 小 / 补丁）顺延到 ours 之上；
 * - 已有条目只有一边改了正文就用那一边；ours 改过版本号（上一轮顺延的结果）沿用 ours 的版本号；
 * - 任何一边删了已有条目、两边把同一条正文改成不一样、同名条目两边各写了一份不同的 → 不合并（返回 ok:false），交回会话。
 * @returns {{ok:true, content:string, renumbered:{title:string, from:string, to:string}[]}|{ok:false, reason:string}}
 */
export function mergeChangelog({ base, ours, theirs }) {
  if ([base, ours, theirs].some(t => typeof t !== 'string')) return { ok: false, reason: '读不到三方内容' };
  const B = splitChangelog(base), O = splitChangelog(ours), T = splitChangelog(theirs);
  if (!B.unique || !O.unique || !T.unique) return { ok: false, reason: '日志里有日期和标题都相同的条目' };
  let preamble;
  if (O.preamble === B.preamble) preamble = T.preamble;
  else if (T.preamble === B.preamble || T.preamble === O.preamble) preamble = O.preamble;
  else return { ok: false, reason: '两边都改了日志页头' };
  for (const b of B.blocks) if (!O.byKey.has(b.key) || !T.byKey.has(b.key)) return { ok: false, reason: `有一边删掉或改名了已有条目：${b.title}` };
  // 已有条目：以 ours 的顺序为准，逐条三方合并
  const kept = [];
  for (const o of O.blocks) {
    const b = B.byKey.get(o.key), t = T.byKey.get(o.key);
    if (!b) { // ours 新增
      if (t && t.rest !== o.rest) return { ok: false, reason: `两边各写了一条同名条目：${o.title}` };
      kept.push(o); continue;
    }
    let rest;
    if (o.rest === b.rest) rest = t.rest;
    else if (t.rest === b.rest || t.rest === o.rest) rest = o.rest;
    else return { ok: false, reason: `两边都改了同一条的正文：${o.title}` };
    kept.push({ ...o, rest, version: o.version !== b.version ? o.version : t.version });
  }
  // theirs 新增：自下而上顺延版本号与日期（插到 ours 顶部后仍保持日期从新到旧）
  let running = topVersion(kept), floorDate = topDate(kept), prev = null;
  const seenKeys = new Set(kept.map(b => b.key));
  const clampDate = (block) => {
    const date = floorDate && block.date < floorDate ? floorDate : block.date;
    floorDate = date;
    const key = `${date}|${block.title}`;
    if (seenKeys.has(key)) return null;
    seenKeys.add(key);
    return date === block.date ? block : { ...block, date, key, rest: `${date}${block.rest.slice(block.date.length)}` };
  };
  const added = [], renumbered = [];
  for (const t of [...T.blocks].reverse()) {
    const mine = !B.byKey.has(t.key) && !O.byKey.has(t.key);
    if (!mine || !parseVersion(t.version)) {
      if (mine) {
        const entry = clampDate(t);
        if (!entry) return { ok: false, reason: `顺延日期后与已有条目重名：${t.title}` };
        added.unshift(entry);
      } else if (parseVersion(t.version) && (!prev || compareVersion(t.version, prev) > 0)) prev = t.version;
      continue;
    }
    const [a, b] = parseVersion(t.version), [pa, pb] = parseVersion(prev) ?? [a, b];
    const level = a !== pa ? 'major' : b !== pb ? 'minor' : 'patch';
    const next = !running || compareVersion(t.version, running) > 0 ? t.version : bumpVersion(running, level);
    const entry = clampDate({ ...t, version: next });
    if (!entry) return { ok: false, reason: `顺延日期后与已有条目重名：${t.title}` };
    if (next !== t.version) renumbered.unshift({ title: t.title, from: t.version, to: next });
    added.unshift(entry);
    prev = t.version; running = next;
  }
  return { ok: true, content: preamble + [...added, ...kept].map(entryText).join(''), renumbered };
}

// maxBuffer 放大：主样式表超过 1 MB，默认缓冲区会 ENOBUFS，`git show` 失败被当成「文件不存在」，每次都误报它改了。
function git(args, cwd) { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 }); }

/** 找对比基线：显式 base > main 与 head（默认 HEAD）的共同祖先 > origin/main；都没有返回 null（不判定）。 */
export function findBase(cwd = root, base, head = 'HEAD') {
  for (const ref of base ? [base] : ['main', 'origin/main']) {
    try { return git(['merge-base', head, ref], cwd).trim(); } catch { /* 下一个 */ }
  }
  return null;
}

/** @returns {{status:'ok'|'missing'|'version'|'skipped', base:string|null, changed:string[], missing:string[], added:number, version:string|null, baseVersion:string|null, versionProblem:string}} */
export function checkChangelog({ cwd = root, base, head, workingTree } = {}) {
  const sha = findBase(cwd, base, head ?? 'HEAD');
  if (!sha) return { status: 'skipped', base: null, changed: [], missing: [], added: 0, version: null, baseVersion: null, versionProblem: '' };
  const show = (file) => {
    try { return git(['show', `${sha}:${file}`], cwd); } catch (e) {
      if (/ENOBUFS|maxBuffer/i.test(String(e?.code ?? e?.message))) throw e; // 读不出来不等于文件不存在，别静默当成「新增」
      return null;
    }
  };
  // 给了 head 就读那个提交里的文件（部署集成候选只是个提交，没有工作区）；否则读工作区。
  const now = (file) => {
    if (head && !workingTree) { try { return git(['show', `${head}:${file}`], cwd); } catch { return null; } }
    try {
      const path = join(workingTree ? realpathSync(workingTree) : cwd, file);
      if (workingTree && (realpathSync(path) !== path || !statSync(path).isFile())) return null;
      return readFileSync(path, 'utf8');
    } catch { return null; }
  };
  const changed = WATCHED.filter(file => {
    const before = show(file), after = now(file);
    if (before === after) return false;
    return file === TOKENS_FILE && before !== null && after !== null ? tokensBlock(before) !== tokensBlock(after) : true;
  });
  const oldEntries = parseChangelog(show(CHANGELOG) ?? ''), oldKeys = new Set(oldEntries.map(e => `${e.date}|${e.title}`));
  const nowEntries = parseChangelog(now(CHANGELOG) ?? '');
  const added = nowEntries.filter(e => !oldKeys.has(`${e.date}|${e.title}`));
  // 片段：相对基线新增或改过的才算这次的记录（还没合并进日志的旧片段不替这次改动背书）
  const listNow = () => {
    if (head && !workingTree) { try { return git(['ls-tree', '-r', '--name-only', head, '--', `${FRAGMENTS_DIR}/`], cwd).split('\n'); } catch { return []; } }
    try { return readdirSync(join(workingTree ? realpathSync(workingTree) : cwd, FRAGMENTS_DIR)).map(name => `${FRAGMENTS_DIR}/${name}`); } catch { return []; }
  };
  const fragments = listNow().filter(isFragmentPath).sort().map(file => ({ file, text: now(file) })).filter(f => f.text !== null && f.text !== show(f.file)).map(f => ({ file: f.file, ...parseFragment(f.text) }));
  const badFragment = fragments.find(f => f.problem);
  const covered = new Set([...added, ...fragments.filter(f => !f.problem)].flatMap(e => e.files));
  const missing = changed.filter(f => !covered.has(f));
  // 版本号：main 上已有带版本的条目后才强制（第一次引入版本号的那次提交不会被自己卡住）。
  const baseVersion = topVersion(oldEntries), version = topVersion(nowEntries);
  let versionProblem = '';
  if (baseVersion && added.length) {
    const bare = added.filter(e => !parseVersion(e.version));
    if (bare.length) versionProblem = `新增条目缺版本号：${bare.map(e => e.title).join('、')}`;
    else if (compareVersion(topVersion(added), baseVersion) <= 0) versionProblem = `新增条目的最高版本 ${topVersion(added)} 没有超过 main 上的 ${baseVersion}`;
  }
  // 片段格式不对和版本号不对一样：记录写了但不合规，沿用同一个状态（各处已经会展示 versionProblem）
  if (!versionProblem && badFragment) versionProblem = `片段 ${badFragment.file} 格式不对：${badFragment.problem}`;
  return { status: missing.length ? 'missing' : versionProblem ? 'version' : 'ok', base: sha, changed, missing, added: added.length + fragments.length, fragments: fragments.length, version, baseVersion, versionProblem };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const opt = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  if (process.argv[2] === 'compile') {
    try {
      const r = compilePending(opt('--cwd') ?? root);
      if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: true, ...r }));
      else console.log(r.compiled.length ? `已合并 ${r.compiled.length} 个片段：${r.compiled.map(c => `${c.version} ${c.title}`).join('；')}` : '没有待合并的片段。');
      process.exit(0);
    } catch (e) {
      if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, detail: e.message }));
      else console.error(e.message);
      process.exit(1);
    }
  }
  const r = checkChangelog({ workingTree: opt('--working-tree'), base: opt('--base'), head: opt('--head'), ...(opt('--cwd') ? { cwd: opt('--cwd') } : {}) });
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else if (r.status === 'skipped') console.log('设计变更日志：找不到 main 作为对比基线，跳过。');
  else if (r.status === 'ok') console.log(`设计变更日志：通过（当前版本 ${r.version ?? '未编号'}，监控文件改动 ${r.changed.length} 个，新增日志 ${r.added} 条）。`);
  else if (r.status === 'version') {
    console.error(`设计变更日志：${r.versionProblem.startsWith('片段') ? '片段不合规' : '版本号不对'}。${r.versionProblem}。`);
    console.error(`推荐写法：在 ${FRAGMENTS_DIR}/ 下新建一个 .md，第一行「## YYYY-MM-DD · 标题」，不写版本号，用「- 级别：补丁 / 小版本 / 大版本」说明（上线时自动编号）。`);
  } else {
    console.error(`设计变更日志：缺记录。以下规范性文件相对 main 有改动，但没有新增记录覆盖它们：`);
    for (const f of r.missing) console.error(`  - ${f}`);
    console.error(`在 ${FRAGMENTS_DIR}/ 下新建一个 .md（一条改动一个文件，文件名随意）：第一行「## YYYY-MM-DD · 标题」，再写「- 级别：补丁 / 小版本 / 大版本」「- 文件：」（用反引号列出这些路径）「- 为什么：」「- 依据：」。不用写版本号，也不要改 ${CHANGELOG}，上线时自动编号合并。`);
  }
  process.exit(r.status === 'missing' || r.status === 'version' ? 1 : 0);
}
