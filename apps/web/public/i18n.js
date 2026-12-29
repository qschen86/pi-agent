"use strict";
/*
 * 合己多语言（v4.36）：界面语言 + 翻译函数 _t()。
 *
 * - 中文原文就是词典的键：_t("新建会话") 在英文下查 i18n-en.js 的词典，查不到原样返回中文。
 * - 占位符：_t("共 {n} 条", { n }) → 英文词典里写 "{n} item{n|s}"；{n|单数|复数} 按 n 是否为 1 取一段，
 *   只写一段时当复数后缀（{n|s}）。
 * - 语言怎么定：本设备手动选过的（heji.locale.v1）优先；没选过时，公开版（<html data-edition="homebrew">）
 *   跟随系统语言（中文→简体中文，其他→English），完整实例默认简体中文（维护者实例、验收截图不受影响）。
 * - 本文件在 <head> 里同步加载、排在所有脚本前面：英文时用 document.write 同步插入词典脚本，
 *   保证后面所有脚本（含模块顶层就算好的常量文案）执行时词典已经就绪。中文下不下载词典。
 * - 选择写进 cookie heji_lang，服务端据此返回对应语言的提示，并给模型注入对应语言的系统提示。
 */
(function () {
  const KEY = "heji.locale.v1";
  const COOKIE = "heji_lang";
  const LOCALES = ["zh-CN", "en"];
  const root = document.documentElement;
  const norm = (v) => {
    const s = String(v || "").toLowerCase();
    if (!s) return null;
    if (s.startsWith("zh")) return "zh-CN";
    if (s.startsWith("en")) return "en";
    return null;
  };
  function saved() {
    try { const v = localStorage.getItem(KEY); return LOCALES.includes(v) ? v : null; } catch { return null; }
  }
  function systemLocale() {
    const list = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language];
    for (const item of list) { const hit = norm(item); if (hit) return hit; }
    return "en";
  }
  const publicEdition = root.dataset.edition === "homebrew";
  /** 用户此刻的选择：zh-CN / en；没手动选过是 system。 */
  const mode = () => saved() || "system";
  /** 实际生效的语言。 */
  function resolve() {
    const s = saved();
    if (s) return s;
    return publicEdition ? systemLocale() : "zh-CN";
  }
  const locale = resolve();
  root.lang = locale;
  try { document.cookie = `${COOKIE}=${locale}; path=/; max-age=34560000; samesite=lax`; } catch { /* cookie 不可用时服务端按默认语言 */ }

  const dict = Object.create(null);
  function register(lang, entries) {
    if (lang !== locale || !entries) return;
    for (const key of Object.keys(entries)) dict[key] = entries[key];
  }
  function fill(text, params) {
    if (!params) return text;
    return text.replace(/\{(\w+)(?:\|([^{}|]*)(?:\|([^{}|]*))?)?\}/g, (all, name, one, other) => {
      if (!(name in params)) return all;
      const value = params[name];
      if (one === undefined) return value == null ? "" : String(value);
      const singular = Number(value) === 1;
      if (other === undefined) return singular ? "" : one; // {n|s}：复数后缀
      return singular ? one : other;
    });
  }
  /** 翻译：中文原文当键，查不到就用原文。 */
  // 同一句中文在英文里要分语境（如页面标题用复数）时：_t("运行时", { _ctx: "plural" }) 先查「运行时#plural」，查不到退回「运行时」
  function translate(zh, params) {
    if (zh == null) return "";
    const key = String(zh);
    const ctx = params && params._ctx != null ? dict[`${key}#${params._ctx}`] : undefined;
    const hit = locale === "zh-CN" ? undefined : ctx !== undefined ? ctx : dict[key];
    return fill(hit === undefined ? key : hit, params);
  }
  /** 本设备的语言：system / zh-CN / en。切换后整页重载，所有文案按新语言重新渲染。 */
  function setMode(next, { reload = true } = {}) {
    const value = LOCALES.includes(next) ? next : "system";
    try {
      if (value === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, value);
    } catch { /* 存储不可用时只在本页生效 */ }
    const effective = value === "system" ? (publicEdition ? systemLocale() : "zh-CN") : value;
    try { document.cookie = `${COOKIE}=${effective}; path=/; max-age=34560000; samesite=lax`; } catch { /* 同上 */ }
    // 原生壳把同一个选择带进其他入口源（同深色模式的做法）；浏览器里没人接，无副作用。
    try { window.dispatchEvent(new CustomEvent("pi-locale-change", { detail: { mode: value, locale: effective } })); } catch { /* 忽略 */ }
    if (reload && effective !== locale) location.reload();
    return effective;
  }
  /** 时间显示用的时区：中文沿用北京时间（现状不变），英文跟随设备时区。 */
  const timeZone = () => (locale === "zh-CN" ? "Asia/Shanghai" : undefined);
  /** 给 Intl / toLocaleString 用的语言标签。 */
  const intl = () => (locale === "zh-CN" ? "zh-CN" : "en-US");

  /*
   * index.html 里写死的静态骨架（顶栏、加载失败提示等）：DOM 就绪后按原文整段对照翻译一次。
   * 只处理文字节点和 title / aria-label / placeholder 三个属性；带 translate="no" 的子树（消息正文等用户内容）跳过。
   */
  const ATTRS = ["title", "aria-label", "placeholder"];
  const CJK = /[\u3400-\u9fff]/;
  function translateTree(node) {
    if (locale === "zh-CN" || !node) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === 1 && (n.getAttribute("translate") === "no" || n.tagName === "SCRIPT" || n.tagName === "STYLE")) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let n = walker.currentNode; n; n = walker.nextNode()) {
      if (n.nodeType === 3) {
        const raw = n.nodeValue, text = raw.trim();
        if (text && CJK.test(text) && dict[text] !== undefined) n.nodeValue = raw.replace(text, dict[text]);
        continue;
      }
      for (const attr of ATTRS) {
        const v = n.getAttribute && n.getAttribute(attr);
        if (v && CJK.test(v) && dict[v] !== undefined) n.setAttribute(attr, dict[v]);
      }
    }
  }
  if (locale !== "zh-CN") {
    // 词典地址放在 <head> 的 <template id="i18n-dicts"> 里：带内容版本号、不会被执行，Service Worker 也按惰性资源对待（中文不下载）。
    const dicts = document.getElementById("i18n-dicts");
    const tag = dicts && dicts.content ? dicts.content.querySelector(`script[data-i18n-dict="${locale}"]`) : null;
    const src = tag && tag.getAttribute("src");
    // 同源、解析阶段同步插入：后面的脚本按顺序执行时词典已注册。
    if (src && document.readyState === "loading") document.write(`<script src="${src.replace(/"/g, "&quot;")}"><\/script>`);
    document.addEventListener("DOMContentLoaded", () => {
      translateTree(document.body);
      if (dict[document.title] !== undefined) document.title = dict[document.title];
    }, { once: true });
  }

  // 日程时区（v4.36 · P2 3a）：公开版英文设备第一次进来时把自己的时区报给服务端，作为实例「日程时区」的默认值。
  // 服务端只在还没定过时区时采用；没登录（401）就不记，下次再报。
  const REPORTED = "heji.scheduleTz.reported.v1";
  if (publicEdition && locale === "en") {
    window.addEventListener("load", () => {
      try {
        if (localStorage.getItem(REPORTED)) return;
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (!timeZone) return;
        fetch("/api/schedule-time-zone/device", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify({ timeZone, locale }) })
          .then((res) => { if (res.ok) localStorage.setItem(REPORTED, "1"); })
          .catch(() => { /* 离线或未登录：下次再报 */ });
      } catch { /* 存储不可用时不报 */ }
    }, { once: true });
  }

  window.i18n = Object.freeze({ locale: () => locale, mode, setMode, register, t: translate, timeZone, intl, translateTree, systemLocale, LOCALES });
  window._t = translate;
})();
