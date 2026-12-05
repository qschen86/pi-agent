/** 在不修改待巡检旧版本代码的情况下，把绝对路径限制在本次隔离实例内。 */
export const UI_PREVIEW_BRIDGE = String.raw`(() => {
  'use strict';
  const prefix = document.currentScript.getAttribute('data-prefix');
  const origin = location.origin;
  Object.defineProperty(document, 'cookie', { get: () => '', set: () => {} });
  const scoped = (value) => {
    const url = new URL(String(value), location.href);
    if (url.origin !== origin) throw new Error('隔离预览不允许访问外部地址');
    if (!url.pathname.startsWith(prefix)) url.pathname = prefix + url.pathname.replace(/^\/+/, '');
    return url.href;
  };
  // opaque sandbox 中不读取控制台的 Cookie、缓存或 localStorage。
  for (const name of ['localStorage', 'sessionStorage']) {
    const values = new Map();
    const storage = { getItem: k => values.has(String(k)) ? values.get(String(k)) : null,
      setItem: (k,v) => { values.set(String(k), String(v)); }, removeItem: k => { values.delete(String(k)); },
      clear: () => values.clear(), key: i => [...values.keys()][i] ?? null, get length() { return values.size; } };
    Object.defineProperty(window, name, { value: storage });
  }
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const request = input instanceof Request ? new Request(scoped(input.url), input) : scoped(input);
    return originalFetch(request, { ...init, credentials: 'omit', mode: 'cors' });
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) { return open.call(this, method, scoped(url), ...rest); };
  if (window.EventSource) {
    const Original = window.EventSource;
    window.EventSource = class extends Original { constructor(url) { super(scoped(url), { withCredentials: false }); } };
  }
  // 预览不能向正式站点安装 Service Worker，也不读取正式站点的离线缓存。
  try { Object.defineProperty(navigator, 'serviceWorker', { value: undefined }); } catch {}
  try { Object.defineProperty(window, 'caches', { value: undefined }); } catch {}
  const resource = value => /^(data:|blob:|#)/i.test(String(value)) ? value : scoped(value);
  const setAttribute = Element.prototype.setAttribute;
  // External evidence links are display content, not permission to make network
  // requests. Disabling them must not throw halfway through rendering a page.
  const blockedLinks = new WeakSet();
  const anchorResource = (element, value) => {
    const url = new URL(String(value), location.href);
    if (url.origin !== origin) {
      blockedLinks.add(element);
      setAttribute.call(element, 'aria-disabled', 'true');
      setAttribute.call(element, 'title', '隔离预览中不打开外部链接');
      return location.href;
    }
    blockedLinks.delete(element);
    return resource(value);
  };
  document.addEventListener('click', event => {
    const anchor = event.target?.closest?.('a');
    if (anchor && blockedLinks.has(anchor)) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  Element.prototype.setAttribute = function(name, value) {
    if (name.toLowerCase() === 'href' && this instanceof HTMLAnchorElement) value = anchorResource(this, value);
    else if (['src', 'href', 'poster', 'action'].includes(name.toLowerCase())) value = resource(value);
    return setAttribute.call(this, name, value);
  };
  for (const [type, names] of [[HTMLScriptElement,['src']], [HTMLLinkElement,['href']],
    [HTMLImageElement,['src']], [HTMLAnchorElement,['href']], [HTMLMediaElement,['src']], [HTMLSourceElement,['src']]]) {
    for (const name of names) {
      const descriptor = Object.getOwnPropertyDescriptor(type.prototype, name);
      if (descriptor?.set) Object.defineProperty(type.prototype, name, { ...descriptor,
        set(value) { return descriptor.set.call(this, type === HTMLAnchorElement ? anchorResource(this, value) : resource(value)); } });
    }
  }
})();`;
