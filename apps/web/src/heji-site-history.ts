/**
 * 官网 heji.pro 发布记录与前后对比（v4.31 P3，2026-12-15 用户确认）。
 *
 * 官网每次上线 = 公开仓 example-user/heji-site 的一次提交（publish.mjs --push），所以发布记录直接读这份提交历史，
 * 和线上真实发出去的内容一致。对比只和上一次比：
 * - 更新日志：这次带进来的开源版本（上一次对应版本之后、这次对应版本为止）在 changelog.json 里的中英说明；
 * - 文案：中文页 / 英文页按区块抽出可见文字，逐行比改前改后（更新日志区块由上一项覆盖，不重复列）；
 * - 截图：assets/shots/ 下按文件内容哈希比，改了的给出改前改后两张图（经本服务转发，不让浏览器直连 GitHub）。
 * 提交一旦推送就不会变，对比结果按提交缓存。
 */

export interface SiteRelease {
  sha: string;
  /** 上线时间（ISO） */
  at: string;
  /** 对应的开源版本（从提交说明「对应开源 vX」读） */
  version?: string;
  /** 维护仓源提交（提交说明「源 xxx」） */
  source?: string;
  parent?: string;
}

export interface SectionChange { id: string; label: string; removed: string[]; added: string[] }
export interface ShotChange { name: string; label: string; before?: string; after?: string }
export interface ReleaseNotes { version: string; zh: string[]; en: string[] }

export interface SiteReleaseDiff {
  release: SiteRelease;
  /** 上一次官网发布；首次上线时没有 */
  previous?: SiteRelease;
  /** 这次带进官网的开源版本更新说明，从新到旧 */
  versions: ReleaseNotes[];
  pages: { zh: SectionChange[]; en: SectionChange[] };
  shots: ShotChange[];
}

export interface SiteReleaseSummary extends SiteRelease {
  first: boolean;
  versions: string[];
  /** 首个版本的第一条说明，列表里当摘要 */
  headline?: string;
  textChanges: number;
  shotChanges: number;
  error?: string;
}

export interface SiteHistoryDeps {
  /** 公开仓提交，从新到旧 */
  commits(): Promise<Array<{ sha: string; at: string; message: string; parent?: string }>>;
  /** 某次提交里的文本文件 */
  file(sha: string, path: string): Promise<string>;
  /** 某次提交 assets/shots/ 下的文件 → 内容哈希 */
  shots(sha: string): Promise<Record<string, string>>;
  /** 维护仓里官网更新日志（优先用发布时的源提交，取不到用 main） */
  changelog(source?: string): Promise<Record<string, { zh?: string[]; en?: string[] }>>;
  /** 某次提交里 assets/shots/<name> 的原始字节 */
  shot(sha: string, name: string): Promise<Buffer>;
}

const SECTIONS: Record<string, string> = {
  hero: '首屏', why: '为什么是合己', scenes: '主要场景', agents: '聚合的 Agent', privacy: '数据在本机', install: '安装', foot: '页脚'
};
const SHOT_LABELS: Record<string, string> = {
  'workbench.webp': '首屏 · 桌面工作台',
  'phone-home.webp': '首屏 · 手机（浅色）',
  'phone-home-dark.webp': '首屏 · 手机（夜间）',
  'phone-report.webp': '场景 · 一句话交给 Agent',
  'phone-tool.webp': '场景 · 做个小工具',
  'phone-schedule.webp': '场景 · 记日程待办'
};
const SHA = /^[0-9a-f]{40}$/;
export const SHOT_NAME = /^(?:[a-z]{2}\/)?[a-z0-9-]+\.(?:webp|png|jpg)$/;

const parts = (v: string) => v.replace(/^v/, '').split('.').map(Number);
function compare(a: string, b: string) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

export function parseRelease(commit: { sha: string; at: string; message: string; parent?: string }): SiteRelease {
  const version = commit.message.match(/对应开源\s*v(\d+\.\d+\.\d+)/)?.[1];
  const source = commit.message.match(/源\s*([0-9a-f]{7,40})/)?.[1];
  return { sha: commit.sha, at: commit.at, ...(version ? { version } : {}), ...(source ? { source } : {}), ...(commit.parent ? { parent: commit.parent } : {}) };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
const decode = (text: string) => text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => ENTITIES[name] ?? '');

/** 官网页面按区块抽出看得见的文字，一段一行。脚本、样式、属性都不算。 */
export function pageSections(html: string): Array<{ id: string; label: string; lines: string[] }> {
  const body = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  const blocks: Array<{ id: string; label: string; lines: string[] }> = [];
  const pattern = /<(section|footer)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  for (const match of body.matchAll(pattern)) {
    const attrs = match[2] ?? '';
    const key = match[1]!.toLowerCase() === 'footer' ? 'foot' : (attrs.match(/class="([a-z-]+)/)?.[1] ?? '');
    if (!(key in SECTIONS)) continue;
    const lines = decode(match[3]!.replace(/<[^>]+>/g, '\n'))
      .split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
    blocks.push({ id: key, label: SECTIONS[key]!, lines });
  }
  return blocks;
}

/** 逐行比较（最长公共子序列），返回删掉的行与新增的行，保持原有顺序。 */
export function diffLines(before: string[], after: string[]): { removed: string[]; added: string[] } {
  const n = before.length, m = after.length;
  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    table[i]![j] = before[i] === after[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  }
  const removed: string[] = [], added: string[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) { i++; j++; }
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) removed.push(before[i++]!);
    else added.push(after[j++]!);
  }
  while (i < n) removed.push(before[i++]!);
  while (j < m) added.push(after[j++]!);
  return { removed, added };
}

export function sectionChanges(beforeHtml: string, afterHtml: string): SectionChange[] {
  const before = new Map(pageSections(beforeHtml).map(block => [block.id, block]));
  const changes: SectionChange[] = [];
  for (const block of pageSections(afterHtml)) {
    const { removed, added } = diffLines(before.get(block.id)?.lines ?? [], block.lines);
    if (removed.length || added.length) changes.push({ id: block.id, label: block.label, removed, added });
    before.delete(block.id);
  }
  for (const block of before.values()) if (block.lines.length) changes.push({ id: block.id, label: block.label, removed: block.lines, added: [] });
  return changes;
}

/** 接口层要的能力：真实实现与 UI 演示后台共用。 */
export interface SiteHistoryService {
  summaries(): Promise<SiteReleaseSummary[]>;
  diff(sha: string): Promise<SiteReleaseDiff>;
  shot(sha: string, name: string): Promise<Buffer>;
}

export class HejiSiteHistory implements SiteHistoryService {
  private list?: { at: number; releases: SiteRelease[] };
  private readonly diffs = new Map<string, Promise<SiteReleaseDiff>>();
  constructor(private readonly deps: SiteHistoryDeps, private readonly now: () => number = Date.now) {}

  shot(sha: string, name: string): Promise<Buffer> {
    if (!SHA.test(sha) || !SHOT_NAME.test(name)) return Promise.reject(Error('截图参数不对'));
    return this.deps.shot(sha, name);
  }

  async releases(): Promise<SiteRelease[]> {
    if (this.list && this.now() - this.list.at < 60_000) return this.list.releases;
    const releases = (await this.deps.commits()).filter(commit => SHA.test(commit.sha)).map(parseRelease);
    this.list = { at: this.now(), releases };
    return releases;
  }

  /** 列表：每次发布带上和上一次相比的改动数；单条算不出来只标在那一条上。 */
  async summaries(limit = 20): Promise<SiteReleaseSummary[]> {
    const releases = (await this.releases()).slice(0, limit);
    return Promise.all(releases.map(async release => {
      try {
        const diff = await this.diff(release.sha);
        return { ...release, first: !diff.previous, versions: diff.versions.map(item => item.version),
          ...(diff.versions[0]?.zh[0] ? { headline: diff.versions[0].zh[0] } : {}),
          textChanges: diff.pages.zh.length + diff.pages.en.length, shotChanges: diff.shots.length };
      } catch (error) {
        return { ...release, first: !release.parent, versions: release.version ? [release.version] : [], textChanges: 0, shotChanges: 0,
          error: (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200) };
      }
    }));
  }

  diff(sha: string): Promise<SiteReleaseDiff> {
    if (!SHA.test(sha)) return Promise.reject(Error('官网发布记录编号不对'));
    let pending = this.diffs.get(sha);
    if (!pending) {
      pending = this.compute(sha);
      this.diffs.set(sha, pending);
      pending.catch(() => this.diffs.delete(sha));
    }
    return pending;
  }

  private async compute(sha: string): Promise<SiteReleaseDiff> {
    const releases = await this.releases();
    const index = releases.findIndex(item => item.sha === sha);
    if (index < 0) throw Error('没有这次官网发布记录');
    const release = releases[index]!;
    const previous = releases[index + 1];
    const changelog = await this.deps.changelog(release.source).catch(() => this.deps.changelog());
    const versions = Object.keys(changelog)
      .filter(version => /^\d+\.\d+\.\d+$/.test(version))
      .filter(version => (!release.version || compare(version, release.version) <= 0)
        && (previous?.version ? compare(version, previous.version) > 0 : version === release.version))
      .sort((a, b) => compare(b, a))
      .map(version => ({ version, zh: changelog[version]?.zh ?? [], en: changelog[version]?.en ?? [] }));
    if (!previous) return { release, versions, pages: { zh: [], en: [] }, shots: [] };
    const [zhBefore, zhAfter, enBefore, enAfter, shotsBefore, shotsAfter] = await Promise.all([
      this.deps.file(previous.sha, 'index.html'), this.deps.file(sha, 'index.html'),
      this.deps.file(previous.sha, 'en/index.html').catch(() => ''), this.deps.file(sha, 'en/index.html').catch(() => ''),
      this.deps.shots(previous.sha), this.deps.shots(sha)
    ]);
    const shots: ShotChange[] = [];
    for (const name of [...new Set([...Object.keys(shotsAfter), ...Object.keys(shotsBefore)])].sort()) {
      if (shotsBefore[name] === shotsAfter[name]) continue;
      shots.push({ name, label: SHOT_LABELS[name] ?? SHOT_LABELS[name.split('/').pop()!] ?? name,
        ...(shotsBefore[name] ? { before: previous.sha } : {}), ...(shotsAfter[name] ? { after: sha } : {}) });
    }
    return { release, previous, versions, pages: { zh: sectionChanges(zhBefore, zhAfter), en: sectionChanges(enBefore, enAfter) }, shots };
  }
}
