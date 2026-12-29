/*
 * 心愿挑战岛 —— 吉祥物「豆豆」（小恐龙）
 * 纯 SVG，不请求任何图片；心情由外层 class 控制：idle / happy / wow / sleepy。
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  function svg(mood, options) {
    options = options || {};
    var cls = "mascot mood-" + (mood || "idle") + (options.className ? " " + options.className : "");
    return (
      _th("<svg class=\"{cls}\" viewBox=\"0 0 120 120\" role=\"img\" aria-label=\"小恐龙豆豆\">" +
        "<ellipse class=\"mascot-shadow\" cx=\"60\" cy=\"109\" rx=\"28\" ry=\"6\"/>" +
        "<g class=\"mascot-tail\">" +
        "<path d=\"M88 82c10 2 18 8 20 16-8 2-16-2-22-9z\" fill=\"#5cc47c\"/>" +
        "</g>" +
        "<g class=\"mascot-body\">" +
        "<path d=\"M44 46l-8-12 14 3 2-13 10 11 7-11 3 13 13-4-7 13z\" fill=\"#3f9e63\"/>" +
        "<ellipse cx=\"60\" cy=\"74\" rx=\"31\" ry=\"30\" fill=\"#6fd18b\"/>" +
        "<ellipse cx=\"60\" cy=\"80\" rx=\"19\" ry=\"20\" fill=\"#e9ffd8\"/>" +
        "<g class=\"mascot-legs\">" +
        "<rect x=\"43\" y=\"94\" width=\"14\" height=\"13\" rx=\"6\" fill=\"#5cc47c\"/>" +
        "<rect x=\"63\" y=\"94\" width=\"14\" height=\"13\" rx=\"6\" fill=\"#5cc47c\"/>" +
        "</g>" +
        "<g class=\"mascot-eyes\">" +
        "<ellipse cx=\"49\" cy=\"66\" rx=\"7\" ry=\"8\" fill=\"#ffffff\"/>" +
        "<ellipse cx=\"71\" cy=\"66\" rx=\"7\" ry=\"8\" fill=\"#ffffff\"/>" +
        "<circle class=\"pupil\" cx=\"50\" cy=\"67\" r=\"3.6\" fill=\"#26374d\"/>" +
        "<circle class=\"pupil\" cx=\"72\" cy=\"67\" r=\"3.6\" fill=\"#26374d\"/>" +
        "<circle cx=\"51.4\" cy=\"65.4\" r=\"1.3\" fill=\"#ffffff\"/>" +
        "<circle cx=\"73.4\" cy=\"65.4\" r=\"1.3\" fill=\"#ffffff\"/>" +
        "</g>" +
        "<ellipse cx=\"40\" cy=\"79\" rx=\"5.2\" ry=\"3.4\" fill=\"#ff9fb1\" opacity=\".75\"/>" +
        "<ellipse cx=\"80\" cy=\"79\" rx=\"5.2\" ry=\"3.4\" fill=\"#ff9fb1\" opacity=\".75\"/>" +
        "<path class=\"mouth\" d=\"M53 82q7 6 14 0\" fill=\"none\" stroke=\"#2f6b45\" stroke-width=\"2.6\" stroke-linecap=\"round\"/>" +
        "<circle cx=\"53\" cy=\"75\" r=\"1.4\" fill=\"#2f6b45\" opacity=\".5\"/>" +
        "<circle cx=\"67\" cy=\"75\" r=\"1.4\" fill=\"#2f6b45\" opacity=\".5\"/>" +
        "</g>" +
        "<g class=\"mascot-arms\">" +
        "<rect x=\"26\" y=\"74\" width=\"10\" height=\"16\" rx=\"5\" fill=\"#5cc47c\" transform=\"rotate(18 31 82)\"/>" +
        "<rect x=\"84\" y=\"74\" width=\"10\" height=\"16\" rx=\"5\" fill=\"#5cc47c\" transform=\"rotate(-18 89 82)\"/>" +
        "</g>" +
        "<g class=\"mascot-sparkles\" fill=\"#ffcf3d\">" +
        "<path d=\"M22 40l2.6 6.4L31 49l-6.4 2.6L22 58l-2.6-6.4L13 49l6.4-2.6z\"/>" +
        "<path d=\"M99 30l1.8 4.4L105 36l-4.2 1.8L99 42l-1.8-4.2L93 36l4.2-1.6z\"/>" +
        "</g>" +
        "</svg>", { cls })
    );
  }

  root.ChallengeMascot = { svg: svg, name: _t("豆豆") };
})(typeof window !== "undefined" ? window : globalThis);
