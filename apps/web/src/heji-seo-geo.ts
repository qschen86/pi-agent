/** SEO/GEO observations use source dates; never infer indexing or citations from HTTP or traffic. */
export interface SeoGeoInput {
  date: string; collectedAt: string;
  bing?: { date: string; impressions: number; clicks: number };
}
export function seoGeoSummary(day: SeoGeoInput): string {
  const b = day.bing;
  const valid = b && /^\d{4}-\d{2}-\d{2}$/.test(b.date) && b.date <= day.date &&
    Number.isSafeInteger(b.impressions) && b.impressions >= 0 && Number.isSafeInteger(b.clicks) && b.clicks >= 0 && b.clicks <= b.impressions;
  const search = valid ? `展示 ${b.impressions}、点击 ${b.clicks}、CTR ${b.impressions ? `${(b.clicks / b.impressions * 100).toFixed(2)}%` : '暂无数据（展示为零）'}（Bing 站长平台；统计日 ${b.date}${b.date < day.date ? '；延迟数据，不代表报表当日' : ''}）` : '展示、点击、CTR 暂无数据（Bing 未返回可靠统计）';
  return `SEO/GEO：${search}；索引状态、搜索排名暂无数据（缺官方 URL 检查及排名记录）；AI 来源访问暂无数据（当前聚合来源不能核验逐次 AI 来源）；AI 引用暂无可用数据（尚未可靠接入 Bing AI Performance Beta；范围仅 Microsoft Copilots and Partners，不代表全 AI 平台）；技术可索引性暂无数据（缺当日线上检查）。采集时间 ${Number.isFinite(Date.parse(day.collectedAt)) ? new Date(day.collectedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) + '（北京时间）' : '暂无数据'}；报表日 ${day.date}（北京时间）。`;
}
