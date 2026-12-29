import { DigestError, digestError, type DigestErrorCode } from './mail-digest-error.js';
import { errorClassOf } from '@pi-agent/model-port';
import { mailBody, type DigestSource, type DigestSummarizer } from './mail-digest-model.js';
import type { MailImportReport } from './mail-digest-import.js';
/** Mail is untrusted data; business writes use validated application services, never model actions. */
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CapabilityGateway } from '@pi-agent/capability-gateway';
import { beijingDateKey, beijingParts } from './platform-time.js';

export interface DigestRules { connectionId: string; contacts: string[]; topics: string[]; blocked: string[]; time: string }
interface Mail { id: string; threadId: string; from: string; subject: string; snippet: string; labels: string[] }
export interface DigestItem extends Mail { reason: string; action: string; included: boolean; href: string }
interface SkippedMail { id: string; threadId?: string; reason: 'GMAIL_READ' }
interface Report { imports?: MailImportReport; requestId?: string; mode?: 'ai-v2'; model?: string; id: string; at: string; rules: DigestRules; items: DigestItem[]; limited: boolean; failed?: number; skipped?: SkippedMail[] }
interface State { imports?: MailImportReport; rules?: DigestRules; enabled: boolean; preview?: Report; reports: Report[]; lastDate?: string; error?: string; errorCode?: DigestErrorCode }
type PreviewRequest = { id: string; status: 'pending' } | { id: string; status: 'failed'; code: DigestErrorCode; error: string };
export function validateRules(raw: unknown): DigestRules {
  const r = raw as Partial<DigestRules>;
  if (!r || typeof r.connectionId !== 'string' || !r.connectionId.trim() || typeof r.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time ?? '')) throw new DigestError('INVALID_RULES');
  const list = (v: unknown): string[] => {
    if (!Array.isArray(v) || v.length > 50 || v.some(x => typeof x !== 'string' || x.length > 200)) throw new DigestError('INVALID_RULES');
    return [...new Set(v.map(x => x.trim().toLowerCase()).filter(Boolean))];
  };
  return { connectionId: r.connectionId, time: r.time!, contacts: list(r.contacts), topics: list(r.topics), blocked: list(r.blocked) };
}
export function classify(m: Mail, r: DigestRules): DigestItem {
  const text = (m.subject + ' ' + m.snippet).toLowerCase();
  const address = (m.from.match(/<([^>]+)>/)?.[1] ?? m.from).trim().toLowerCase();
  const urgent = /payment failed|unusual sign.in|security alert|past due|action required|付款失败|扣款失败|安全警报|异常登录|逾期|需要.*(回复|审批)|请.*(回复|审批)/i.test(text);
  let reason = urgent ? '安全、付款异常或待处理事项' : r.blocked.includes(address) ? '屏蔽发件人' :
    r.contacts.includes(address) ? '重点联系人' : r.topics.some(t => text.includes(t)) ? '关注主题' :
    /verification code|one.time password|验证码|动态口令/i.test(text) ? '验证码' :
    m.labels.includes('CATEGORY_PROMOTIONS') || /unsubscribe|促销|限时优惠|cold outreach/i.test(text) ? '促销或营销订阅' :
    m.labels.includes('CATEGORY_SOCIAL') ? '普通社交通知' : '未匹配关注规则';
  const included = urgent || ['重点联系人', '关注主题'].includes(reason);
  return { ...m, included, reason, action: urgent ? '打开原邮件核实并处理' : included ? '阅读原邮件，确认是否需要回复' : '', href: 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(m.threadId) };
}
type Gateway = Pick<CapabilityGateway, 'connections' | 'invoke'>;
export class MailDigest {
  private state: State = { enabled: false, reports: [] };
  private loaded: Promise<void | DigestError>;
  private busy = false;
  private previewRequest?: PreviewRequest;
  private importRequest?: { id: string; status: 'pending' | 'done' | 'failed'; error?: string };
  constructor(private file: string, private gateway: () => Gateway, private notify: (report: Report) => void, private summarize?: DigestSummarizer,
    private importMail?: (connectionId: string, now: Date, preview: boolean) => Promise<MailImportReport>) {
    this.loaded = readFile(file, 'utf8').then(s => { this.state = JSON.parse(s); }).catch(e => { if (e.code !== 'ENOENT') return new DigestError('LOAD_FAILED'); });
  }
  private async ready() {
    const failure = await this.loaded;
    if (failure) throw failure;
  }
  private async save(state: State) {
    try {
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = this.file + '.' + randomUUID() + '.tmp';
      await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
      await rename(tmp, this.file);
      this.state = state;
    } catch { throw new DigestError('SAVE_FAILED'); }
  }
  async view() {
    await this.ready();
    return { ...this.state, previewRequest: this.previewRequest, importRequest: this.importRequest };
  }
  async previewStatus(requestId: string) {
    await this.ready();
    if (this.state.preview?.requestId === requestId) return { preview: this.state.preview };
    return { previewRequest: this.previewRequest?.id === requestId ? this.previewRequest : undefined };
  }
  private connection(r: DigestRules) {
    const c = this.gateway().connections().find(c => c.id === r.connectionId && c.provider === 'google' && c.driverId === 'google-oauth' && c.status === 'connected' && !c.expired && c.resources.includes('mailbox:me'));
    if (!c) throw new DigestError('GMAIL_CONNECTION');
    return c;
  }
  private async collect(r: DigestRules, now: Date): Promise<Report> {
    const c = this.connection(r), g = this.gateway();
    const invoke = async (capabilityId: string, input: Record<string, unknown>) => {
      try {
        return (await g.invoke({ sessionId: 'platform:mail-digest', turnId: randomUUID() }, { connectionId: c.id, capabilityId, resource: 'mailbox:me', input }) as { result: any }).result;
      } catch { throw new DigestError('GMAIL_READ'); }
    };
    // Fixed bounded window. Pagination is explicitly reported, never presented as complete.
    const result = await invoke('google.mailbox.threads', { query: 'after:' + Math.floor((now.getTime() - 86400000) / 1000) + ' before:' + Math.floor(now.getTime() / 1000) + ' -in:spam -in:trash', maxResults: 25, view: 'messages' });
    if (!this.summarize) throw new DigestError('MODEL_CALL');
    const sources: DigestSource[] = [];
    const items: DigestItem[] = [];
    const skipped: SkippedMail[] = [];
    const seen = new Set<string>();
    let readFailure: DigestError | undefined;
    for (const ref of result.messages ?? []) {
      let m: any;
      try {
        m = await invoke('google.mailbox.message', { messageId: ref.id, format: 'full' });
      } catch (error) {
        readFailure ??= digestError(error, 'GMAIL_READ');
        skipped.push({ id: String(ref.id), ...(typeof ref.threadId === 'string' ? { threadId: ref.threadId } : {}), reason: 'GMAIL_READ' });
        continue;
      }
      const header = (name: string) => String((m.payload?.headers ?? []).find((h: any) => String(h.name).toLowerCase() === name)?.value ?? '').slice(0, 1000);
      sources.push({ id: m.id, from: header("from"), subject: header("subject"), body: mailBody(m.payload) || String(m.snippet ?? "") });
      const item = classify({ id: m.id, threadId: m.threadId, from: header('from'), subject: header('subject'), snippet: String(m.snippet ?? '').slice(0, 1000), labels: m.labelIds ?? [] }, r);
      if (seen.has(m.threadId)) { item.included = false; item.reason = '同一会话合并'; }
      item.href = 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent(c.account ?? '') + '#all/' + encodeURIComponent(m.threadId);
      seen.add(m.threadId); items.push(item);
    }
    if (skipped.length && !items.length) throw readFailure ?? new DigestError('GMAIL_READ');
    const decisions = await this.summarize(sources, r).catch(error => {
      const timeout = error instanceof Error && errorClassOf(error.message) === 'timeout';
      throw digestError(error, timeout ? 'MODEL_TIMEOUT' : 'MODEL_CALL');
    });
    for (const item of items) {
      const d = decisions.find(d => d.id === item.id);
      if (!d) throw new DigestError('MODEL_SOURCE');
      item.included = d.included; item.snippet = d.summary; item.reason = d.reason; item.action = d.action;
      const address = (item.from.match(/<([^>]+)>/)?.[1] ?? item.from).trim().toLowerCase();
      if (r.blocked.includes(address) && !/安全|异常|security/i.test(d.reason)) { item.included = false; item.reason = '屏蔽发件人'; }
    }
    return { id: randomUUID(), mode: 'ai-v2', model: 'deepseek-flash', at: now.toISOString(), rules: r, items, limited: !!result.nextPageToken,
      ...(skipped.length ? { failed: skipped.length, skipped } : {}) };
  }
  private requestId(raw: unknown) {
    const id = (raw as { requestId?: unknown } | null)?.requestId;
    if (id !== undefined && (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id))) throw new DigestError('INVALID_REQUEST');
    return id;
  }
  async preview(raw: unknown) {
    await this.ready();
    return this.begin(raw, this.requestId(raw));
  }
  async startPreview(raw: unknown) {
    await this.ready();
    const id = this.requestId(raw) ?? randomUUID();
    // Redelivery of a known request must never trigger a second Gmail read.
    if (this.state.preview?.requestId === id) return { preview: this.state.preview };
    if (this.previewRequest?.id === id) return { previewRequest: this.previewRequest };
    const result = this.begin(raw, id);
    void result.catch(() => { /* runPreview publishes the classified failure for polling. */ });
    return { previewRequest: { id, status: 'pending' as const } };
  }
  private failPreview(id: string | undefined, error: unknown) {
    const failure = digestError(error);
    if (id) this.previewRequest = { id, status: 'failed', code: failure.code, error: failure.message };
    console.warn('[mail-digest] preview failed', failure.code);
    return failure;
  }
  // Validate and acquire the lock synchronously, before returning an acknowledgement.
  private begin(raw: unknown, id?: string) {
    if (this.busy) throw new DigestError('BUSY');
    let rules: DigestRules;
    try { rules = validateRules(raw); }
    catch (error) { throw this.failPreview(id, error); }
    this.busy = true;
    this.previewRequest = id ? { id, status: 'pending' } : undefined;
    return this.runPreview(rules, id);
  }
  private async runPreview(rules: DigestRules, id?: string) {
    try {
      const report = await this.collect(rules, new Date());
      if (this.importMail) report.imports = await this.runImports(rules.connectionId, new Date(report.at), true);
      if (id) report.requestId = id;
      await this.save({ ...this.state, preview: report });
      this.previewRequest = undefined;
      return report;
    } catch (error) {
      throw this.failPreview(id, error);
    } finally { this.busy = false; }
  }
  private async runImports(connectionId: string, now: Date, preview: boolean): Promise<MailImportReport> {
    try { return await this.importMail!(connectionId, now, preview); }
    catch { return { at: now.toISOString(), preview, scanned: 0, limited: true, items: [], error: '邮件自动导入未完成，请检查连接及存储后重试' }; }
  }
  async configure(raw: unknown) {
    await this.ready();
    if (this.busy) throw new DigestError('BUSY');
    const input = raw as { enabled?: boolean; previewId?: string };
    if (typeof input?.enabled !== 'boolean') throw new DigestError('INVALID_REQUEST');
    const next = { ...this.state, enabled: input.enabled };
    if (input.enabled) {
      const p = this.state.preview;
      if (!p || p.mode !== 'ai-v2' || p.id !== input.previewId || Date.now() - Date.parse(p.at) > 86400000) throw new DigestError('PREVIEW_REQUIRED');
      this.connection(p.rules);
      next.rules = p.rules;
      delete next.error;
      delete next.errorCode;
      // First automatic report is tomorrow; enabling never sends a report immediately.
      next.lastDate = beijingDateKey();
    }
    this.busy = true;
    try { await this.save(next); return this.state; }
    finally { this.busy = false; }
  }
  private async runAutomatic(now: Date) {
    const date = beijingDateKey(now);
    const next = { ...this.state, lastDate: date };
    try {
      // Import independently of priority selection and even if digest summarisation fails later.
      if (this.importMail) next.imports = await this.runImports(this.state.rules!.connectionId, now, false);
      const report = await this.collect(this.state.rules!, now);
      if (next.imports) report.imports = next.imports;
      delete next.error;
      delete next.errorCode;
      await this.save({ ...next, reports: [report, ...this.state.reports].slice(0, 30) });
      try { this.notify(report); } catch { throw new DigestError('NOTIFY_FAILED'); }
    } catch (error) {
      const failure = digestError(error);
      console.warn('[mail-digest] automatic digest failed', failure.code);
      this.state = { ...this.state, ...(next.imports ? { imports: next.imports } : {}), lastDate: date, error: failure.message, errorCode: failure.code };
      if (failure.code !== 'SAVE_FAILED') {
        try { await this.save(this.state); }
        catch { console.warn('[mail-digest] failed to persist automatic digest status', 'SAVE_FAILED'); }
      }
    }
  }
  async tick(now = new Date()) {
    await this.ready();
    if (this.busy || !this.state.enabled || !this.state.rules) return;
    const p = beijingParts(now)!;
    const time = String(p.hour).padStart(2,'0') + ':' + String(p.minute).padStart(2,'0');
    const date = beijingDateKey(now);
    if (time < this.state.rules.time || this.state.lastDate === date) return;
    this.busy = true;
    try { await this.runAutomatic(now); }
    finally { this.busy = false; }
  }
  async retry(now = new Date()) {
    await this.ready();
    if (this.busy) throw new DigestError('BUSY');
    if (!this.state.enabled || !this.state.rules || this.state.lastDate !== beijingDateKey(now)
      || !this.state.errorCode || this.state.errorCode === 'NOTIFY_FAILED') throw new DigestError('RETRY_NOT_AVAILABLE');
    this.busy = true;
    try { await this.runAutomatic(now); return this.state; }
    finally { this.busy = false; }
  }
  async startImportRetry(now = new Date()) {
    await this.ready();
    if (this.busy) throw new DigestError('BUSY');
    if (!this.state.enabled || !this.state.rules || !this.importMail) throw new DigestError('RETRY_NOT_AVAILABLE');
    this.busy = true;
    const id = randomUUID(), connectionId = this.state.rules.connectionId;
    this.importRequest = { id, status: 'pending' };
    void (async () => {
      try {
        const imports = await this.runImports(connectionId, now, false);
        await this.save({ ...this.state, imports });
        this.importRequest = { id, status: 'done' };
      } catch {
        this.importRequest = { id, status: 'failed', error: '导入结果未能保存，请稍后重新打开日报核对' };
      } finally { this.busy = false; }
    })();
    return this.view();
  }
}
