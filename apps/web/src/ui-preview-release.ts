import { readFile } from 'node:fs/promises';
import { SHOT_NAME, type SiteHistoryService, type SiteRelease, type SiteReleaseDiff, type SiteReleaseSummary } from './heji-site-history.js';
import type { OpenSourceRelease } from './open-source-release.js';

/** HTTP contract shared by the real publisher and the UI-only preview. */
export type ReleaseService = Pick<OpenSourceRelease, 'status' | 'inspect' | 'approve' | 'cancel' | 'dismiss' | 'retry'> & Partial<Pick<OpenSourceRelease,'localJobs'>>;

/**
 * demo：正常流程；empty：没有历史版本；analysis-failed：检测会失败；build-failed：构建会失败（可「继续发布」再失败）；
 * refreshing：手上已有一份待确认的候选，后台正在用最新代码更新检测结果（部署后的自动检测）。
 */
export type PreviewReleaseMode = 'demo' | 'empty' | 'analysis-failed' | 'build-failed' | 'refreshing';
export const PREVIEW_RELEASE_MODES: readonly PreviewReleaseMode[] = ['demo', 'empty', 'analysis-failed', 'build-failed', 'refreshing'];
/** 后台更新演示：检测一直挂着，方便截「更新中」的画面。 */
const REFRESHING_MS = 30 * 60_000;

/** Entirely in-memory demo. Never constructs the publisher or reads a repository,
 * credentials, release state, model account or GitHub. Each preview owns its state. */
export class PreviewOpenSourceRelease implements ReleaseService {
  private plan: Awaited<ReturnType<OpenSourceRelease['status']>>['plan'] = null;
  private job: Awaited<ReturnType<OpenSourceRelease['status']>>['job'] = null;
  private analysisAt: number | undefined;
  private analysisError: string | undefined;
  private queries = 0;
  private history: Array<{ version: string; status: string; at: string; features: number; files: number }>;

  // Only the in-memory UI demo reads this optional delay. It makes loading
  // states reproducible without changing the production publisher's timing.
  constructor(private readonly mode: PreviewReleaseMode = 'demo',
    private readonly stepMs = Math.max(1000, Math.min(60_000, Number(process.env.PI_UI_PREVIEW_RELEASE_STEP_MS) || 1000)),
    private readonly query: { failAfter?: number; delayAfter?: number; delayMs?: number } = {
      failAfter: Number(process.env.PI_UI_PREVIEW_RELEASE_FAIL_AFTER) || 0,
      delayAfter: Number(process.env.PI_UI_PREVIEW_RELEASE_DELAY_AFTER) || 0,
      delayMs: Math.max(0, Math.min(60_000, Number(process.env.PI_UI_PREVIEW_RELEASE_QUERY_MS) || 0))
    }) {
    this.history = mode === 'empty' ? [] : [{ version: '0.1.4', status: 'published', at: '演示数据 · 2026-12-01', features: 3, files: 12 }];
    if (mode === 'refreshing') { this.plan = this.demoPlan(); this.analysisAt = Date.now() - 90_000; }
  }
  private demoPlan(): NonNullable<Awaited<ReturnType<OpenSourceRelease['status']>>['plan']> {
    return {
      id: 'preview-candidate', source: 'a'.repeat(40), base: 'b'.repeat(40), commit: 'c'.repeat(40),
      latest: 'v0.1.4', version: '0.1.5',
      changes: [{ area: '工作台界面', brain: false, files: ['apps/web/public/app.js', 'apps/web/public/styles.css'] }],
      assessment: { summary: '演示候选：改善手机阅读与发布状态提示。', blocked: false, features: [
        { title: '手机阅读体验优化', area: '工作台界面', assessment: '演示功能：调整内容间距，保留完整操作入口。' },
        { title: '发布状态提示', area: '开源发布', assessment: '演示功能：清楚展示构建进度和历史版本。' }
      ] }
    };
  }
  async status() {
    this.queries += 1;
    if (this.query.failAfter && this.queries >= this.query.failAfter) throw Error('演示：发布查询暂时不可用，请重试查询（未连接真实发布后台）');
    if (this.query.delayAfter && this.queries >= this.query.delayAfter && (this.query.delayMs ?? 0) > 0) {
      await new Promise<void>(resolve => setTimeout(resolve, this.query.delayMs));
    }
    if (this.analysisAt !== undefined && Date.now() - this.analysisAt >= this.stepMs && this.mode === 'analysis-failed') {
      this.analysisError = '演示：发布分析失败，请重新分析。原因：演示环境模拟的检测失败（未执行真实检测）';
      this.analysisAt = undefined;
    } else if (this.analysisAt !== undefined && Date.now() - this.analysisAt >= (this.mode === 'refreshing' ? REFRESHING_MS : this.stepMs)) {
      this.plan = this.demoPlan();
      if (this.mode === 'empty') {
        this.plan.changes = [];
        this.plan.assessment.features = [];
      }
      this.analysisAt = undefined;
    }
    if (this.job && this.job.phase !== 'complete' && !this.job.error && Date.now() - this.job.startedAt >= Math.max(3000, this.stepMs) && this.mode === 'build-failed') {
      this.job = { ...this.job, error: '演示：构建失败，Release 还没有公开（演示环境模拟的失败，未执行真实构建）' };
    } else if (this.job && this.job.phase !== 'complete' && !this.job.error && Date.now() - this.job.startedAt >= Math.max(3000, this.stepMs)) {
      this.job = { ...this.job, phase: 'complete' };
      this.plan = null;
      this.history.unshift({ version: this.job.plan.version, status: 'published', at: '演示完成 · 未执行真实发布', features: this.job.approved.length, files: 2 });
    }
    return structuredClone({ preview: true, plan: this.plan, job: this.job, history: this.history,
      analysis: { state: this.analysisAt !== undefined ? 'running' : this.analysisError ? 'failed' : this.plan ? 'ready' : 'idle',
        ...(this.analysisAt !== undefined ? { startedAt: this.analysisAt } : {}), ...(this.analysisError ? { error: this.analysisError } : {}) } });
  }
  async inspect(refresh = false) {
    if (refresh && this.analysisAt === undefined && (!this.job || this.job.phase === 'complete')) {
      // 和真实后台一致：已有能确认的候选时，重新检测期间它照常可看可确认。
      if (!this.plan?.changes.length) this.plan = null;
      this.analysisError = undefined;
      this.analysisAt = Date.now();
    }
    return this.status();
  }
  async approve(id: unknown, selected: unknown) {
    if (!this.plan || id !== this.plan.id || !Array.isArray(selected) ||
        selected.some(i => !Number.isInteger(i) || !this.plan!.assessment.features[i])) throw Error('演示候选或功能选择无效');
    this.job = { plan: this.plan, approved: [...new Set<number>(selected)].map(i => this.plan!.assessment.features[i]!.title), phase: 'building', startedAt: Date.now() };
    return structuredClone(this.job);
  }
  async cancel(id: unknown) {
    if (typeof id !== 'string') throw Error('演示候选已失效');
    if (id !== (this.job?.phase !== 'complete' ? this.job?.plan.id : undefined) && id !== this.plan?.id) throw Error('演示候选已失效');
    this.job = null;
    this.plan = null;
    this.analysisAt = undefined;
    this.analysisError = undefined;
    return this.status();
  }
  async dismiss(id: unknown) { return this.cancel(id); }
  async retry(id: unknown): Promise<NonNullable<Awaited<ReturnType<OpenSourceRelease['status']>>['job']>> {
    if (!this.job?.error || id !== this.job.plan.id) throw Error('当前演示没有失败的构建，请新建发布');
    const { error: _error, ...rest } = this.job;
    this.job = { ...rest, startedAt: Date.now() };
    return structuredClone(this.job);
  }
}

/** UI 演示用的官网同步：固定「等你确认」，点同步只在内存里切状态，不碰 heji.pro、GitHub 或会话。 */
export class PreviewHejiSiteSync {
  private state: 'waiting' | 'behind' = 'waiting';
  constructor(private readonly mode: PreviewReleaseMode) {}
  async status() {
    if (this.mode === 'empty') return { state: 'current' as const, online: '0.1.19', latest: '0.1.19' };
    return this.state === 'waiting'
      ? { state: 'waiting' as const, online: '0.1.15', latest: '0.1.19', mode: 'content' as const, session: 'preview-site-session',
        reasons: ['新增「设计规范一键导出」，官网功能介绍可补一句', '界面改版后工作台截图需要重拍'] }
      : { state: 'behind' as const, online: '0.1.15', latest: '0.1.19' };
  }
  async sync() { this.state = 'waiting'; return this.status(); }
}

/** UI 演示用的官网发布记录：两次发布、一处文案和一张截图改动；截图取仓库里的官网素材，不碰 GitHub。 */
export class PreviewHejiSiteHistory implements SiteHistoryService {
  private readonly releases: SiteRelease[];
  constructor(private readonly mode: PreviewReleaseMode) {
    this.releases = mode === 'empty' ? [] : [
      { sha: 'b'.repeat(40), at: '2026-12-15T13:11:44Z', version: '0.1.19', parent: 'a'.repeat(40) },
      { sha: 'a'.repeat(40), at: '2026-12-10T07:36:56Z', version: '0.1.15' }
    ];
  }
  private notes(version: string) {
    return { version, zh: [`演示：v${version} 的更新说明`, '稳定性与细节改进'], en: [`Demo: what changed in v${version}`, 'Stability and detail improvements'] };
  }
  async summaries(): Promise<SiteReleaseSummary[]> {
    return this.releases.map((release, index) => index === this.releases.length - 1
      ? { ...release, first: true, versions: [release.version!], headline: this.notes(release.version!).zh[0], textChanges: 0, shotChanges: 0 }
      : { ...release, first: false, versions: ['0.1.19', '0.1.18', '0.1.17', '0.1.16'], headline: this.notes('0.1.19').zh[0], textChanges: 3, shotChanges: 1 });
  }
  async diff(sha: string): Promise<SiteReleaseDiff> {
    const index = this.releases.findIndex(item => item.sha === sha);
    if (index < 0) throw Error('没有这次官网发布记录');
    const release = this.releases[index]!, previous = this.releases[index + 1];
    if (!previous) return { release, versions: [this.notes(release.version!)], pages: { zh: [], en: [] }, shots: [] };
    return {
      release, previous, versions: ['0.1.19', '0.1.18', '0.1.17', '0.1.16'].map(version => this.notes(version)),
      pages: {
        zh: [
          { id: 'hero', label: '首屏', removed: ['v0.1.15 · 2026-12-09 发布'], added: ['v0.1.19 · 2026-12-14 发布'] },
          { id: 'scenes', label: '主要场景', removed: ['演示：做个小工具（旧说明）'], added: ['演示：做个小工具，做好就放进产物库'] },
          { id: 'foot', label: '页脚', removed: ['当前版本 v0.1.15'], added: ['当前版本 v0.1.19'] }
        ],
        en: [{ id: 'hero', label: '首屏', removed: ['v0.1.15 · 2026-12-09 released'], added: ['v0.1.19 · 2026-12-14 released'] }]
      },
      shots: [{ name: 'phone-tool.webp', label: '场景 · 做个小工具', before: previous.sha, after: release.sha }]
    };
  }
  async shot(_sha: string, name: string): Promise<Buffer> {
    if (!SHOT_NAME.test(name) || name.includes('/')) throw Error('截图参数不对');
    return readFile(new URL(`../../../sites/heji/assets/shots/${name}`, import.meta.url));
  }
}

/** UI 演示用的官网流量：固定 7 天演示数据（昨天带一条「还差几步」和 Bing 搜索）；刷新只回同一份，不碰 Cloudflare 或 GitHub。 */
export class PreviewHejiTraffic {
  constructor(private readonly mode: PreviewReleaseMode) {}
  async report() {
    if (this.mode === 'empty') return { days: [], runHour: 9, nextRunAt: new Date(Date.now() + 3_600_000).toISOString() };
    const today = Date.parse(`${new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)}T12:00:00+08:00`);
    const visits = [128, 114, 96, 132, 88, 75, 102];
    const day = (back: number) => new Date(today - back * 86_400_000 + 8 * 3_600_000).toISOString().slice(0, 10);
    const days = visits.map((count, i) => ({
      date: day(i + 1),
      collectedAt: new Date(today - i * 86_400_000).toISOString(),
      problems: i === 0 ? ['beacon-blocked' as const] : [],
      visitors: {
        visits: count, pageViews: Math.round(count * 2.6),
        referers: [{ name: 'Google', visits: Math.round(count * 0.41) }, { name: 'GitHub', visits: Math.round(count * 0.27) }, { name: '直接访问', visits: Math.round(count * 0.18) }, { name: 'V2EX', visits: Math.round(count * 0.08) }],
        paths: [{ name: '中文首页', visits: Math.round(count * 1.9) }, { name: 'English', visits: Math.round(count * 0.7) }],
        countries: [{ name: '中国', visits: Math.round(count * 0.62) }, { name: '美国', visits: Math.round(count * 0.21) }, { name: '日本', visits: Math.round(count * 0.06) }],
        devices: [{ name: '电脑', visits: Math.round(count * 0.74) }, { name: '手机', visits: Math.round(count * 0.26) }]
      },
      edge: { requests: count * 9 + 52, pageViews: count * 4, threats: 0 },
      github: { views: count, uniques: Math.round(count * 0.18), fromSite14d: 41, downloadsTotal: 160 - i * 8, downloads: 9 - (i % 3) },
      // Bing 晚 2 天出数：报表日的 Bing 卡片显示两天前的展示与点击
      bing: { date: day(i + 3), impressions: 412 - i * 23, clicks: 17 - i, previous: { date: day(i + 4), impressions: 368 - i * 23, clicks: 15 - i } }
    }));
    return { days, runHour: 9, nextRunAt: new Date(today + 21 * 3_600_000).toISOString() };
  }
  refresh() { return this.report(); }
}
