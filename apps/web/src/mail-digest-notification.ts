import type { ServiceNotifications } from './service-notifications.js';

export const MAIL_DIGEST_ROUTE = '#/settings/enhancement/mail-digest';

type DigestSummary = { id: string; at: string; items: readonly { included: boolean }[] };
type Push = (notice: { id: string; title: string; body: string; url: string }) => void;

/** 仅在正式日报保存后调用。站内和设备共用同一开关，推送里只放数量。 */
export function publishMailDigest(report: DigestSummary, inbox: Pick<ServiceNotifications, 'publish'>, push?: Push): void {
  const id = 'mail-digest:' + report.id;
  const title = '邮件日报';
  const body = '已整理 ' + report.items.filter(item => item.included).length + ' 封重点邮件';
  const notice = inbox.publish({ id, app: title, scene: 'mail-digest', title, body, href: MAIL_DIGEST_ROUTE, at: report.at });
  if (notice) push?.({ id, title, body, url: '/' + MAIL_DIGEST_ROUTE });
}
