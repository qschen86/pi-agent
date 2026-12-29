/*
 * 句子侦探社 —— 侦探猫「小探」（程序化 SVG，无外部素材）
 * ------------------------------------------------------------------
 * 只在 JS 里拼字符串，样式和动画全在 CSS（.mascot—）。
 * 眼睛用 CSS 眨眼，尾巴摆动，放大镜随呼吸轻轻晃。
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  function cat(opts) {
    const options = opts || {};
    const mood = options.mood || "idle"; // idle | happy | think | oops
    return (
      _th("<svg class=\"mascot mascot--" +
        "{mood}" +
        "\" viewBox=\"0 0 120 120\" role=\"img\" aria-label=\"侦探猫小探\">" +
        "<g class=\"mascot__tail\"><path d=\"M92 92c14 2 18-6 14-16\" fill=\"none\" stroke=\"#e8a95f\" stroke-width=\"8\" stroke-linecap=\"round\"/></g>" +
        "<g class=\"mascot__body\">" +
        "<ellipse cx=\"60\" cy=\"98\" rx=\"31\" ry=\"15\" fill=\"#f7cd97\"/>" +
        "<ellipse cx=\"60\" cy=\"99\" rx=\"20\" ry=\"9\" fill=\"#ffe3bd\"/>" +
        "</g>" +
        "<g class=\"mascot__head\">" +
        "<path d=\"M32 44 28 20l20 9z\" fill=\"#f7cd97\" stroke=\"#e0a868\" stroke-width=\"2\" stroke-linejoin=\"round\"/>" +
        "<path d=\"M88 44 92 20 72 29z\" fill=\"#f7cd97\" stroke=\"#e0a868\" stroke-width=\"2\" stroke-linejoin=\"round\"/>" +
        "<path d=\"M36 36l-2-9 9 4z\" fill=\"#f2a0a8\"/>" +
        "<path d=\"M84 36l2-9-9 4z\" fill=\"#f2a0a8\"/>" +
        "<circle cx=\"60\" cy=\"58\" r=\"29\" fill=\"#fbd7a5\" stroke=\"#e0a868\" stroke-width=\"2\"/>" +
        "<path d=\"M31 50c3-12 17-19 29-19s26 7 29 19z\" fill=\"#3d6b8f\"/>" +
        "<path d=\"M29 51h62\" stroke=\"#2f5474\" stroke-width=\"6\" stroke-linecap=\"round\"/>" +
        "<g class=\"mascot__eyes\">" +
        "<ellipse cx=\"49\" cy=\"60\" rx=\"7.5\" ry=\"8\" fill=\"#33405c\"/>" +
        "<ellipse cx=\"71\" cy=\"60\" rx=\"7.5\" ry=\"8\" fill=\"#33405c\"/>" +
        "<circle cx=\"51.5\" cy=\"57\" r=\"2.6\" fill=\"#fff\"/>" +
        "<circle cx=\"73.5\" cy=\"57\" r=\"2.6\" fill=\"#fff\"/>" +
        "</g>" +
        "<path class=\"mascot__mouth\" d=\"M55 72q5 6 10 0\" fill=\"none\" stroke=\"#a4703f\" stroke-width=\"3\" stroke-linecap=\"round\"/>" +
        "<path d=\"M60 66l3 4-3 2-3-2z\" fill=\"#f2a0a8\"/>" +
        "<path d=\"M40 66l-10-2M40 72l-10 3M80 66l10-2M80 72l10 3\" stroke=\"#d8a877\" stroke-width=\"2\" stroke-linecap=\"round\"/>" +
        "</g>" +
        "<g class=\"mascot__glass\">" +
        "<circle cx=\"88\" cy=\"34\" r=\"12\" fill=\"#dff1ff\" fill-opacity=\".55\" stroke=\"#3d6b8f\" stroke-width=\"4\"/>" +
        "<path d=\"M96 44l10 12\" stroke=\"#3d6b8f\" stroke-width=\"6\" stroke-linecap=\"round\"/>" +
        "<path d=\"M82 30q4-4 9-3\" stroke=\"#fff\" stroke-width=\"2.4\" stroke-linecap=\"round\" fill=\"none\" opacity=\".9\"/>" +
        "</g>" +
        "</svg>", { mood })
    );
  }

  root.WDMascot = { cat: cat };
})(typeof globalThis !== "undefined" ? globalThis : this);
