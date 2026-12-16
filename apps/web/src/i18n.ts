/**
 * 合己多语言 · 服务端（v4.36）。
 *
 * - 界面语言由浏览器端 i18n.js 决定，写进 cookie heji_lang；服务端只读这个 cookie。
 *   没有 cookie（第一次打开、脚本还没跑）时：公开版看 Accept-Language，完整实例按中文。
 * - 翻译沿用前端的约定：中文原文是键，查不到就原样返回中文；{name} 占位，{n|s} / {n|单数|复数} 处理复数。
 */
export type Locale = 'zh-CN' | 'en';
export const LOCALES: readonly Locale[] = ['zh-CN', 'en'];
export const LOCALE_COOKIE = 'heji_lang';

export function normalizeLocale(value: unknown): Locale | undefined {
  const s = String(value ?? '').trim().toLowerCase();
  if (!s) return undefined;
  if (s.startsWith('zh')) return 'zh-CN';
  if (s.startsWith('en')) return 'en';
  return undefined;
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

/** 从 Accept-Language 里按优先级取第一个认识的语言；其他语言一律当 English。 */
export function localeFromAcceptLanguage(header: string | undefined): Locale | undefined {
  if (!header) return undefined;
  const ranked = header.split(',').map((item, index) => {
    const [tag, ...params] = item.trim().split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    return { tag: tag!.trim(), q: q ? Number(q.slice(2)) || 0 : 1, index };
  }).filter((item) => item.tag && item.tag !== '*' && item.q > 0).sort((a, b) => b.q - a.q || a.index - b.index);
  if (!ranked.length) return undefined;
  for (const item of ranked) { const hit = normalizeLocale(item.tag); if (hit) return hit; }
  return 'en';
}

export interface LocaleRequest { header(name: string): string | undefined }

/** 这次请求用哪种语言。edition='homebrew' 时没 cookie 就跟随浏览器语言；完整实例默认中文。 */
export function requestLocale(req: LocaleRequest, edition: 'full' | 'homebrew' = 'full'): Locale {
  const chosen = normalizeLocale(cookieValue(req.header('cookie'), LOCALE_COOKIE));
  if (chosen) return chosen;
  if (edition === 'homebrew') return localeFromAcceptLanguage(req.header('accept-language')) ?? 'en';
  return 'zh-CN';
}

/** 给控制台之外的访问者看的页面（产物分享页等）：cookie 选过的优先，其次浏览器语言，都没有按中文。 */
export function visitorLocale(req: LocaleRequest): Locale {
  return normalizeLocale(cookieValue(req.header('cookie'), LOCALE_COOKIE)) ?? localeFromAcceptLanguage(req.header('accept-language')) ?? 'zh-CN';
}

/** 首页 HTML 标上版本（公开版 / 完整实例），浏览器端据此决定默认语言。只改第一个 <html 开始标签。 */
export function markEdition(html: Buffer | Uint8Array | string, edition: 'full' | 'homebrew'): Buffer {
  const text = typeof html === 'string' ? html : Buffer.from(html).toString('utf8');
  return Buffer.from(text.replace(/<html(\s|>)/, (all, tail) => `<html data-edition="${edition}"${tail === '>' ? '>' : tail}`), 'utf8');
}

export type Dictionary = Readonly<Record<string, string>>;
const DICTIONARIES: Partial<Record<Locale, Dictionary>> = {};

/** 注册某个语言的服务端词典（按模块分开注册，后注册的同键覆盖前面的）。 */
export function registerDictionary(locale: Locale, entries: Dictionary): void {
  if (locale === 'zh-CN') return;
  DICTIONARIES[locale] = { ...(DICTIONARIES[locale] ?? {}), ...entries };
}

export function fill(text: string, params?: Record<string, unknown>): string {
  if (!params) return text;
  return text.replace(/\{(\w+)(?:\|([^{}|]*)(?:\|([^{}|]*))?)?\}/g, (all, name: string, one?: string, other?: string) => {
    if (!(name in params)) return all;
    const value = params[name];
    if (one === undefined) return value == null ? '' : String(value);
    const singular = Number(value) === 1;
    if (other === undefined) return singular ? '' : one;
    return singular ? one : other;
  });
}

/** 服务端翻译：中文原文当键，查不到原样返回。 */
export function tr(locale: Locale | undefined, zh: string, params?: Record<string, unknown>): string {
  const hit = locale && locale !== 'zh-CN' ? DICTIONARIES[locale]?.[zh] : undefined;
  return fill(hit ?? zh, params);
}

/** 会话语言只区分 en 和默认中文（与 runtime-sessions 的 SessionLocale 同口径）。 */
export function sessionLocaleOf(value: unknown): Locale {
  return value === 'en' ? 'en' : 'zh-CN';
}
