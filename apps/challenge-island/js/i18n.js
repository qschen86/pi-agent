/*
 * 样板应用的多语言（v4.36 · P2 第四批）——五个样板应用共用同一份实现（和 capsule.js 一样逐字相同，测试会校验）。
 *
 * · 语言跟随合己主站：地址里的 ?lang= → 同源 localStorage「heji.locale.v1」（用户在设置里选的）
 *   → cookie「heji_lang」（主站按版本 / 系统语言算出的实际语言）→ 简体中文。
 * · 只翻外壳：各应用的 js/i18n-en.js 只收标题、按钮、设置这类界面文案；题目、讲解、业务内容等不进词典，
 *   _t() 查不到就原样返回中文（用户 2026-12-16 确认：这些是给中国小学生 / 家庭的内容）。
 * · 写法与主站 i18n.js 一致：中文原文当键，{name} 占位、{n|s} 复数、{ _ctx } 语境词条。
 *   _th(html, params) 只翻 HTML 模板里的文字段和 title / aria-label / placeholder / alt。
 */
(function (root) {
  "use strict";
  var LOCALES = ["zh-CN", "en"];
  var KEY = "heji.locale.v1";

  function pick(value) { return LOCALES.indexOf(value) >= 0 ? value : null; }
  function resolve() {
    try {
      var q = pick(new URLSearchParams(root.location.search).get("lang"));
      if (q) return q;
    } catch (_) { /* 地址解析不了就看下一项 */ }
    try {
      var saved = pick(root.localStorage.getItem(KEY));
      if (saved) return saved;
    } catch (_) { /* 存储不可用 */ }
    try {
      var m = /(?:^|;\s*)heji_lang=([^;]+)/.exec(root.document.cookie || "");
      var fromCookie = m && pick(decodeURIComponent(m[1]));
      if (fromCookie) return fromCookie;
    } catch (_) { /* cookie 不可用 */ }
    return "zh-CN";
  }
  var locale = resolve();
  try { root.document.documentElement.lang = locale; } catch (_) { /* 忽略 */ }

  var dict = Object.create(null);
  function register(lang, entries) {
    if (lang !== locale || !entries) return;
    for (var key in entries) if (Object.prototype.hasOwnProperty.call(entries, key)) dict[key] = entries[key];
  }
  function fill(text, params) {
    if (!params) return text;
    return text.replace(/\{(\w+)(?:\|([^{}|]*)(?:\|([^{}|]*))?)?\}/g, function (all, name, one, other) {
      if (!(name in params)) return all;
      var value = params[name];
      if (one === undefined) return value == null ? "" : String(value);
      var singular = Number(value) === 1;
      if (other === undefined) return singular ? "" : one;
      return singular ? one : other;
    });
  }
  /** 翻译：中文原文当键，查不到（内容类文字）就用原文。 */
  function translate(zh, params) {
    if (zh == null) return "";
    var key = String(zh);
    var hit;
    if (locale !== "zh-CN") {
      var ctx = params && params._ctx != null ? dict[key + "#" + params._ctx] : undefined;
      hit = ctx !== undefined ? ctx : dict[key];
    }
    return fill(hit === undefined ? key : hit, params);
  }

  var CJK = /[　-〿㐀-鿿＀-￯]/;
  function esc(v) { return String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  /** HTML 模板：只把文字段和 title / aria-label / placeholder / alt 逐段过 _t，再按 params 填占位符。 */
  function translateHtml(tpl, params) {
    var out = String(tpl);
    if (locale !== "zh-CN") {
      out = out.replace(/\b(title|aria-label|placeholder|alt)="([^"]*)"/g, function (m, a, v) {
        if (!CJK.test(v)) return m;
        var tr = translate(v);
        return tr === v ? m : a + '="' + esc(tr).replace(/"/g, "&quot;") + '"';
      });
      out = (">" + out + "<").replace(/>([^<>]*)</g, function (m, text) {
        var t = text.trim();
        if (!t || !CJK.test(t)) return m;
        var tr = translate(t);
        if (tr === t) return m;
        var at = text.indexOf(t);
        return ">" + text.slice(0, at) + esc(tr) + text.slice(at + t.length) + "<";
      }).slice(1, -1);
    }
    return params ? fill(out, params) : out;
  }

  /** index.html 里写死的静态文案：按原文整段对照翻译一次（文字节点 + 常用属性）；translate="no" 的子树跳过。 */
  var ATTRS = ["title", "aria-label", "placeholder", "alt"];
  function translateTree(node) {
    if (locale === "zh-CN" || !node) return;
    var doc = root.document;
    var walker = doc.createTreeWalker(node, 1 | 4, {
      acceptNode: function (n) {
        if (n.nodeType === 1 && (n.getAttribute("translate") === "no" || n.tagName === "SCRIPT" || n.tagName === "STYLE")) return 2;
        return 1;
      },
    });
    for (var n = walker.currentNode; n; n = walker.nextNode()) {
      if (n.nodeType === 3) {
        var raw = n.nodeValue, text = raw.trim();
        if (text && CJK.test(text) && dict[text] !== undefined) n.nodeValue = raw.replace(text, dict[text]);
        continue;
      }
      for (var i = 0; i < ATTRS.length; i++) {
        var v = n.getAttribute && n.getAttribute(ATTRS[i]);
        if (v && CJK.test(v) && dict[v] !== undefined) n.setAttribute(ATTRS[i], dict[v]);
      }
    }
  }
  if (locale !== "zh-CN") {
    var run = function () {
      translateTree(root.document.body);
      if (dict[root.document.title] !== undefined) root.document.title = dict[root.document.title];
    };
    if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", run, { once: true });
    else root.setTimeout(run, 0);
  }

  /** 给 Intl / toLocaleString 用的语言标签。 */
  function intl() { return locale === "zh-CN" ? "zh-CN" : "en-US"; }

  root.appI18n = Object.freeze({ locale: function () { return locale; }, register: register, t: translate, th: translateHtml, intl: intl, translateTree: translateTree });
  root._t = translate;
  root._th = translateHtml;
})(window);
