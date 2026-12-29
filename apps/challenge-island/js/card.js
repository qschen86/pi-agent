/*
 * 心愿挑战岛 —— 魔法纪念卡（照片 + 相框 + 手写文字）
 * ------------------------------------------------------------------
 * 拍完照片后随机抽几个基础相框和基础风格，整张卡一起印成一张图再上传，
 * 所以相册里看到的就是当时那张纪念卡。
 *
 * 相框底部是一块「手写留言区」，从上到下依次是：
 *   1. 打卡时写的一句话（孩子 / 家长自己的文字）
 *   2. 自动生成的四句小诗（AI 或本机兜底）
 *   3. 打卡时间（北京时间，带小小的时钟标记）
 * 这三段文字都用同一种手写字体（儿童手写 / 楷书 / 毛笔 / 行书 / 草书 / 行草 / 小篆可选），
 * 字体是随产物一起打包的 woff2，断网、换手机都长一个样。
 *
 * 全部用 Canvas 2D 现场画，不依赖任何外部图片：产物是纯静态、严格同源 CSP。
 * 颜色与几何都按 1080×1440 的设计坐标写，预览与导出只是缩放比不同。
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  var W = 1080;
  var H = 1440;

  /** 设计坐标：照片框、留言区、小诗、打卡时间各占一段，几何顺序由 layout 测出来。 */
  var PHOTO = { x: 100, y: 150, w: 880, h: 756, radius: 36 };
  var TITLE_Y = 104;
  var DIVIDER_Y = 962;
  var NOTE_BOTTOM = 1092;
  var NOTE_LINE = 62;
  var NOTE_MAX_LINES = 2;
  var POEM_TOP = 1158;
  var POEM_LINE = 56;
  var STAMP_Y = 1378;

  var LAYOUT = {
    width: W,
    height: H,
    titleY: TITLE_Y,
    photoTop: PHOTO.y,
    photoBottom: PHOTO.y + PHOTO.h,
    dividerY: DIVIDER_Y,
    noteTop: NOTE_BOTTOM - (NOTE_MAX_LINES - 1) * NOTE_LINE,
    noteBottom: NOTE_BOTTOM,
    noteLine: NOTE_LINE,
    noteMaxLines: NOTE_MAX_LINES,
    poemTop: POEM_TOP,
    /** 没写留言时小诗整体上移一行，底部不至于空一大块。 */
    poemTopWithoutNote: POEM_TOP - NOTE_LINE,
    poemLine: POEM_LINE,
    poemBottom: POEM_TOP + 3 * POEM_LINE,
    stampY: STAMP_Y
  };

  /* ---------------- 手写字体 ---------------- */

  var FONTS = [
    { id: "kids", name: _t("童趣手写"), family: "CI-Kids", file: "fonts/kids.woff2", scale: 1.0 },
    { id: "kai", name: _t("清秀楷书"), family: "CI-Kai", file: "fonts/kai.woff2", scale: 1.0, classic: true },
    { id: "brush", name: _t("毛笔书法"), family: "CI-Brush", file: "fonts/brush.woff2", scale: 1.04, classic: true },
    { id: "xing", name: _t("行书"), family: "CI-Xing", file: "fonts/zhimang.woff2", scale: 1.04, classic: true },
    { id: "cao", name: _t("草书"), family: "CI-Cao", file: "fonts/cao.woff2", scale: 1.0, classic: true },
    { id: "longcang", name: _t("行草"), family: "CI-LongCang", file: "fonts/longcang.woff2", scale: 1.0, classic: true },
    { id: "zhuan", name: _t("小篆"), family: "CI-Zhuan", file: "fonts/zhuanshu.woff2", scale: 1.26, classic: true }
  ];

  /**
   * 每款字切成两级（见 scripts/subset-challenge-fonts.py）：
   * * `<family>-Card`：卡片固定文案 + 挑战岛界面用字，几十到三百多 KB，打卡弹层打开就预取；
   * * `<family>`：上面这些 + GB2312 一级常用字，留言超出第一级时才按需下载。
   * 两级同名不同族，让浏览器某个字在第一级里缺了就自动往下一级 / 系统字体找。
   */
  function cardFamily(font) {
    return font.family + "-Card";
  }

  /** 古代书法字体：家长可以在「更多 → 纪念卡古代字体」里勾选，打卡时随机抽一种。 */
  function classicFonts() {
    return FONTS.filter(function (font) { return font.classic === true; });
  }

  /** 字体文件缺字时浏览器会按这个顺序往后找，手机上不会出现方框。 */
  var FALLBACK = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif';

  function fontStack(font) {
    return '"' + cardFamily(font) + '", "' + font.family + '", ' + FALLBACK;
  }

  function fontOf(id) {
    return byId(FONTS, id) || FONTS[0];
  }

  function canvasFont(font, size, weight) {
    return (weight || 600) + " " + Math.round(size) + "px " + fontStack(font);
  }

  var fontLoads = {};

  /** 第一级字表：卡片固定文案 + 挑战岛界面用字（scripts/subset-challenge-fonts.py 生成）。 */
  function cover() {
    var api = root.ChallengeFontCover;
    return api && typeof api.inCard === "function" ? api : null;
  }

  /** 这段文字光靠第一级字体够不够。没有字表时当作「需要第二级」，宁可多下一级也别缺字。 */
  function needsCommon(text) {
    var api = cover();
    return api ? !api.inCard(text) : true;
  }

  function loadFace(family, sample) {
    var doc = root.document;
    if (!doc || !doc.fonts || typeof doc.fonts.load !== "function") return Promise.resolve(true);
    if (!fontLoads[family]) {
      fontLoads[family] = doc.fonts
        .load('32px "' + family + '"', sample || "打卡时间小星星今天阅读")
        .then(function () {
          return true;
        })
        .catch(function () {
          return false;
        });
    }
    return fontLoads[family];
  }

  /** 第一级：卡片自己的文案（小诗 / 时间 / 提示语 / 界面固定文字）。 */
  function ensureCardFont(fontId, sample) {
    return loadFace(cardFamily(fontOf(fontId)), sample);
  }

  /** 第二级：常用字，只有文字超出第一级字表才需要。 */
  function ensureCommonFont(fontId, sample) {
    return loadFace(fontOf(fontId).family, sample);
  }

  /**
   * 预取：打卡弹层一打开就先把第一级拉下来，边写留言边看要不要第二级。
   * 照片拍完时字体已经在手机上，就不用再看着字形从系统字体跳成手写体。
   */
  function warm(fontId, text) {
    var sample = String(text || "");
    return ensureCardFont(fontId, sample).then(function (ok) {
      if (!sample || !needsCommon(sample)) return ok;
      return ensureCommonFont(fontId, sample);
    });
  }

  /** 预取第二级：打开弹层时先把常用字那级也拉下来（下过一次就进缓存，以后不用再下）。 */
  function warmCommon(fontId) {
    return ensureCommonFont(fontId, "");
  }

  /** 两级都已经在本机可用时不用再等：直接画一版，不用画两遍。 */
  function faceReady(family) {
    var doc = root.document;
    if (!doc || !doc.fonts || typeof doc.fonts.check !== "function") return true;
    try {
      return doc.fonts.check('32px "' + family + '"');
    } catch (_) {
      return true;
    }
  }

  function sampleOf(options) {
    return [options.title, options.note, options.stamp, (options.lines || []).join("")].join(" ");
  }

  /**
   * 等字体，但不等太久。第二级字体还有 MB 级（小篆 2.4MB），手机第一次用到时要下载，
   * 网络慢的时候不能让「完成打卡」一直转圈，超时就先用备用字体画出来。
   */
  var FONT_WAIT = 5000;

  function waitFonts(fontId, sample, ms) {
    var loading = ensureCardFont(fontId, sample).then(function () {
      return needsCommon(sample) ? ensureCommonFont(fontId, sample) : true;
    });
    var limit = typeof ms === "number" ? ms : FONT_WAIT;
    return new Promise(function (resolve) {
      var settled = false;
      function done() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      }
      var timer = setTimeout(done, limit);
      loading.then(done, done);
    });
  }

  /* ---------------- 相框 ---------------- */

  var FRAMES = [
    {
      id: "starlight",
      name: _t("星光魔法"),
      emoji: "✨",
      theme: "starlight",
      bg: ["#2c2a66", "#5a4ba6"],
      ink: "#fff6da",
      poemInk: "#fff6da",
      accent: "#ffe27a",
      photoBorder: "rgba(255,255,255,0.94)",
      scene: "星星、闪光、彩虹、梦幻夜色"
    },
    {
      id: "champion",
      name: _t("今日小冠军"),
      emoji: "👑",
      theme: "champion",
      bg: ["#b8812a", "#f3cf82"],
      ink: "#fff6da",
      poemInk: "#3f2603",
      accent: "#fff2c4",
      photoBorder: "rgba(255,252,240,0.96)",
      scene: "皇冠、奖杯、彩带、金色光环"
    },
    {
      id: "forest",
      name: _t("森林童话"),
      emoji: "🦊",
      theme: "forest",
      bg: ["#2f6b4a", "#7dbf8b"],
      ink: "#fffdf3",
      poemInk: "#0c2f1f",
      accent: "#ffe9a8",
      photoBorder: "rgba(255,255,250,0.94)",
      scene: "小狐狸、蝴蝶、树叶、蘑菇"
    },
    {
      id: "cosmos",
      name: _t("宇宙探险"),
      emoji: "🚀",
      theme: "cosmos",
      bg: ["#16224a", "#3d5a9b"],
      ink: "#eaf6ff",
      poemInk: "#eaf6ff",
      accent: "#9fe4ff",
      photoBorder: "rgba(240,250,255,0.94)",
      scene: "火箭、行星、月亮、银河"
    },
    {
      id: "comic",
      name: _t("漫画大冒险"),
      emoji: "💥",
      theme: "comic",
      bg: ["#fff8dd", "#ffd166"],
      ink: "#2b2b2b",
      poemInk: "#2b2b2b",
      accent: "#2b2b2b",
      photoBorder: "#2b2b2b",
      scene: "漫画气泡、速度线、搞怪音效"
    },
    {
      id: "diary",
      name: _t("快乐日记"),
      emoji: "📒",
      theme: "diary",
      bg: ["#fdf3e3", "#f7ddc0"],
      ink: "#5b4636",
      poemInk: "#5b4636",
      accent: "#e07a5f",
      photoBorder: "rgba(255,255,255,0.95)",
      scene: "手账、胶带、拍立得、贴纸本"
    }
  ];

  /* ---------------- 风格（基础滤镜） ---------------- */

  var STYLES = [
    { id: "plain", name: _t("原图"), filter: "none", tint: null },
    { id: "warm", name: _t("暖阳"), filter: "saturate(1.12) brightness(1.06) sepia(0.16)", tint: { color: "#ffcf7a", alpha: 0.1, mode: "soft-light" } },
    { id: "candy", name: _t("糖果"), filter: "saturate(1.34) contrast(1.04) brightness(1.04)", tint: { color: "#ff9ec7", alpha: 0.12, mode: "overlay" } },
    { id: "film", name: _t("胶片"), filter: "contrast(1.12) saturate(0.94) sepia(0.22)", tint: { color: "#8a6238", alpha: 0.1, mode: "multiply" } },
    { id: "mono", name: _t("黑白"), filter: "grayscale(1) contrast(1.06)", tint: null },
    { id: "mint", name: _t("清透"), filter: "saturate(1.08) brightness(1.05) hue-rotate(-8deg)", tint: { color: "#9fe4d0", alpha: 0.1, mode: "soft-light" } }
  ];

  function byId(list, id) {
    for (var i = 0; i < list.length; i += 1) if (list[i].id === id) return list[i];
    return undefined;
  }

  function frameOf(id) {
    return byId(FRAMES, id) || FRAMES[0];
  }

  function styleOf(id) {
    return byId(STYLES, id) || STYLES[0];
  }

  /** 每次打卡随机抽 3 个相框 + 3 个风格，小朋友也可以点「换一批」重抽。 */
  function pickRandom(rng) {
    var random = typeof rng === "function" ? rng : Math.random;
    function sample(list, count) {
      var pool = list.map(function (item) { return item.id; });
      var out = [];
      while (pool.length && out.length < count) {
        var index = Math.floor(random() * pool.length) % pool.length;
        out.push(pool.splice(index, 1)[0]);
      }
      return out;
    }
    return { frames: sample(FRAMES, 3), styles: sample(STYLES, 3) };
  }

  /* ---------------- 画图小工具 ---------------- */

  function roundRect(ctx, x, y, w, h, r) {
    var radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(x, y, w, h, radius);
      return;
    }
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function star(ctx, cx, cy, outer, inner, points) {
    var total = points || 5;
    ctx.beginPath();
    for (var i = 0; i < total * 2; i += 1) {
      var angle = (Math.PI / total) * i - Math.PI / 2;
      var radius = i % 2 === 0 ? outer : inner;
      var x = cx + Math.cos(angle) * radius;
      var y = cy + Math.sin(angle) * radius;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  /** 四角闪光的「叮」。 */
  function sparkle(ctx, cx, cy, size) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - size);
    ctx.quadraticCurveTo(cx + size * 0.22, cy - size * 0.22, cx + size, cy);
    ctx.quadraticCurveTo(cx + size * 0.22, cy + size * 0.22, cx, cy + size);
    ctx.quadraticCurveTo(cx - size * 0.22, cy + size * 0.22, cx - size, cy);
    ctx.quadraticCurveTo(cx - size * 0.22, cy - size * 0.22, cx, cy - size);
    ctx.closePath();
  }

  function leaf(ctx, cx, cy, size, angle) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, -size);
    ctx.quadraticCurveTo(size * 0.7, 0, 0, size);
    ctx.quadraticCurveTo(-size * 0.7, 0, 0, -size);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function butterfly(ctx, cx, cy, size, color) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(-size * 0.55, 0, size * 0.55, size * 0.4, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(size * 0.55, 0, size * 0.55, size * 0.4, 0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(60,50,40,0.55)";
    ctx.fillRect(-size * 0.06, -size * 0.42, size * 0.12, size * 0.84);
    ctx.restore();
  }

  function confetti(ctx, list, colors) {
    list.forEach(function (item, index) {
      ctx.save();
      ctx.translate(item[0], item[1]);
      ctx.rotate(item[2]);
      ctx.fillStyle = colors[index % colors.length];
      ctx.globalAlpha = 0.85;
      ctx.fillRect(-9, -4, 18, 8);
      ctx.restore();
    });
    ctx.globalAlpha = 1;
  }

  /** 小小的手绘时钟，用来标记打卡时间。 */
  function drawClock(ctx, cx, cy, size, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(cx, cy, size, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx, cy - size * 0.56);
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + size * 0.4, cy + size * 0.18);
    ctx.stroke();
    ctx.restore();
  }

  /* ---------------- 相框装饰 ---------------- */

  function decorate(ctx, frame, poemTop) {
    var accent = frame.accent;
    var ink = frame.ink;
    if (frame.id === "starlight") {
      var glow = ctx.createRadialGradient(150, 120, 20, 150, 120, 260);
      glow.addColorStop(0, "rgba(255,226,122,0.35)");
      glow.addColorStop(1, "rgba(255,226,122,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, 420);
      var stars = [[64, 300, 16], [1016, 250, 20], [50, 700, 12], [1030, 760, 14], [58, 1210, 13], [1022, 1220, 17], [540, 930, 11], [200, 58, 10], [880, 78, 12]];
      ctx.fillStyle = accent;
      stars.forEach(function (s) { star(ctx, s[0], s[1], s[2], s[2] * 0.42); ctx.fill(); });
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      [[140, 420, 10], [940, 430, 9], [56, 1010, 8], [1024, 1040, 11], [70, 1330, 7]].forEach(function (s) {
        sparkle(ctx, s[0], s[1], s[2]);
        ctx.fill();
      });
      return;
    }
    if (frame.id === "champion") {
      // 皇冠
      ctx.save();
      ctx.translate(540, 58);
      ctx.scale(0.62, 0.62);
      ctx.fillStyle = "#f7d75a";
      ctx.strokeStyle = "#8a5b12";
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(-96, 26);
      ctx.lineTo(-96, -26);
      ctx.lineTo(-48, 4);
      ctx.lineTo(0, -44);
      ctx.lineTo(48, 4);
      ctx.lineTo(96, -26);
      ctx.lineTo(96, 26);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fff6c9";
      ctx.beginPath();
      ctx.arc(0, -50, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#d94f4f";
      ctx.beginPath();
      ctx.arc(0, 4, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      confetti(ctx, [[60, 420, 0.4], [1020, 470, -0.5], [50, 940, 1.1], [1030, 990, -0.9], [64, 1280, 0.7], [1016, 1290, -0.3]], ["#fff2c4", "#ff9f68", "#fffdf2", "#ffd166"]);
      ctx.strokeStyle = "rgba(255,242,196,0.45)";
      ctx.lineWidth = 10;
      roundRect(ctx, PHOTO.x - 22, PHOTO.y - 22, PHOTO.w + 44, PHOTO.h + 44, 52);
      ctx.stroke();
      return;
    }
    if (frame.id === "forest") {
      var leaves = [[52, 380, 26, 0.5], [1028, 440, 30, -0.6], [44, 820, 22, 0.9], [1036, 880, 26, -0.9], [60, 1270, 24, 0.3], [1020, 1280, 28, -0.4], [540, 934, 18, 0.1]];
      leaves.forEach(function (item, index) {
        ctx.fillStyle = index % 2 ? "rgba(35,92,60,0.75)" : "rgba(255,233,168,0.65)";
        leaf(ctx, item[0], item[1], item[2], item[3]);
      });
      butterfly(ctx, 116, 96, 26, "#ffe9a8");
      butterfly(ctx, 964, 116, 22, "#ffd6e6");
      ctx.fillStyle = "rgba(255,233,168,0.5)";
      [[52, 600, 12], [1028, 660, 10], [54, 1080, 9], [1026, 1140, 11]].forEach(function (s) {
        ctx.beginPath();
        ctx.arc(s[0], s[1], s[2], 0, Math.PI * 2);
        ctx.fill();
      });
      return;
    }
    if (frame.id === "cosmos") {
      // 行星 + 光环
      ctx.save();
      ctx.translate(948, 92);
      ctx.fillStyle = "rgba(159,228,255,0.9)";
      ctx.beginPath();
      ctx.arc(0, 0, 40, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.8)";
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.ellipse(0, 0, 70, 22, -0.4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      // 小火箭
      ctx.save();
      ctx.translate(104, 96);
      ctx.rotate(-0.5);
      ctx.fillStyle = "#e9f6ff";
      ctx.beginPath();
      ctx.moveTo(0, -34);
      ctx.quadraticCurveTo(20, 0, 14, 30);
      ctx.lineTo(-14, 30);
      ctx.quadraticCurveTo(-20, 0, 0, -34);
      ctx.fill();
      ctx.fillStyle = "#ffb3c7";
      ctx.beginPath();
      ctx.moveTo(-14, 20);
      ctx.lineTo(-30, 40);
      ctx.lineTo(-10, 34);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(14, 20);
      ctx.lineTo(30, 40);
      ctx.lineTo(10, 34);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#ffd166";
      ctx.beginPath();
      ctx.arc(0, 0, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = accent;
      [[56, 500, 9], [1026, 560, 11], [54, 1040, 8], [1022, 1060, 10], [66, 1250, 8], [1010, 1300, 9]].forEach(function (s) {
        sparkle(ctx, s[0], s[1], s[2]);
        ctx.fill();
      });
      return;
    }
    if (frame.id === "comic") {
      ctx.strokeStyle = "#2b2b2b";
      ctx.lineWidth = 12;
      roundRect(ctx, 34, 34, W - 68, H - 68, 46);
      ctx.stroke();
      // 网点
      ctx.fillStyle = "rgba(43,43,43,0.18)";
      for (var row = 0; row < 9; row += 1) {
        for (var side = 0; side < 2; side += 1) {
          ctx.beginPath();
          ctx.arc(side ? 1014 : 66, 260 + row * 122, 8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // 爆炸角标
      var burst = ctx;
      burst.save();
      burst.translate(128, 100);
      burst.fillStyle = "#ffd166";
      burst.strokeStyle = "#2b2b2b";
      burst.lineWidth = 8;
      burst.beginPath();
      for (var i = 0; i < 20; i += 1) {
        var a = (Math.PI / 10) * i;
        var rr = i % 2 === 0 ? 58 : 32;
        var bx = Math.cos(a) * rr;
        var by = Math.sin(a) * rr;
        if (i === 0) burst.moveTo(bx, by);
        else burst.lineTo(bx, by);
      }
      burst.closePath();
      burst.fill();
      burst.stroke();
      burst.fillStyle = "#2b2b2b";
      burst.font = '900 38px "PingFang SC", system-ui, sans-serif';
      burst.textAlign = "center";
      burst.textBaseline = "middle";
      burst.fillText(_t("砰!"), 0, 2);
      burst.restore();
      return;
    }
    // diary
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = "#f5c7a8";
    ctx.translate(150, 70);
    ctx.rotate(-0.22);
    ctx.fillRect(-90, -20, 180, 40);
    ctx.fillStyle = "#bfe3d0";
    ctx.translate(790, 20);
    ctx.rotate(0.26);
    ctx.fillRect(-70, -18, 150, 36);
    ctx.restore();
    // 手账横线：正好给底部的手写小诗当格子
    ctx.strokeStyle = "rgba(91,70,54,0.2)";
    ctx.lineWidth = 4;
    ctx.setLineDash([2, 16]);
    for (var line = 0; line < 4; line += 1) {
      ctx.beginPath();
      ctx.moveTo(150, poemTop + line * POEM_LINE + 20);
      ctx.lineTo(930, poemTop + line * POEM_LINE + 20);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(224,122,95,0.75)";
    [[56, 400], [1026, 460], [52, 940], [1028, 992]].forEach(function (p) {
      ctx.beginPath();
      ctx.arc(p[0], p[1], 9, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  /* ---------------- 排版 ---------------- */

  function fitFont(ctx, text, maxWidth, startSize, font, weight) {
    var size = startSize;
    while (size > 20) {
      ctx.font = canvasFont(font, size, weight);
      if (ctx.measureText(text).width <= maxWidth) return size;
      size -= 2;
    }
    return size;
  }

  /**
   * 中文按字断行：逐字量宽度，最多 maxLines 行；放不下时最后一行收尾加省略号。
   * 抽出来是为了单测能直接量（measure 可以换成任何可复现的函数）。
   */
  function wrapText(text, maxWidth, measure, maxLines) {
    var source = String(text === undefined || text === null ? "" : text).replace(/\s+/g, " ").trim();
    if (!source) return [];
    var limit = maxLines || 2;
    var lines = [];
    var line = "";
    for (var i = 0; i < source.length; i += 1) {
      var next = line + source[i];
      if (line && measure(next) > maxWidth) {
        lines.push(line);
        line = source[i];
        if (lines.length >= limit) break;
      } else {
        line = next;
      }
    }
    if (lines.length < limit && line) lines.push(line);
    if (lines.length >= limit && lines.join("").length < source.length) {
      var last = lines[limit - 1];
      while (last.length > 1 && measure(last + "…") > maxWidth) last = last.slice(0, -1);
      lines[limit - 1] = last + "…";
    }
    return lines;
  }

  function drawTitle(ctx, title, frame, font) {
    if (!title) return;
    var fontSize = fitFont(ctx, title, 800, 48, font, 700);
    ctx.font = canvasFont(font, fontSize, 700);
    ctx.fillStyle = frame.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(title, 540, TITLE_Y);
  }

  /** 相框底部的分隔线：一条手绘的弧线，中间一颗小星星。 */
  function drawDivider(ctx, frame) {
    ctx.save();
    ctx.strokeStyle = frame.accent;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(150, DIVIDER_Y);
    ctx.bezierCurveTo(340, DIVIDER_Y - 12, 740, DIVIDER_Y + 12, 930, DIVIDER_Y);
    ctx.stroke();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = frame.accent;
    sparkle(ctx, 540, DIVIDER_Y, 13);
    ctx.fill();
    ctx.restore();
  }

  function drawNote(ctx, note, frame, font) {
    if (!note) return;
    var size = 50 * font.scale;
    ctx.font = canvasFont(font, size, 600);
    var lines = wrapText(note, 880, function (text) {
      return ctx.measureText(text).width;
    }, NOTE_MAX_LINES);
    if (!lines.length) return;
    // 两行都放不下时整体缩字号，而不是把话截掉。
    while (size > 28) {
      ctx.font = canvasFont(font, size, 600);
      var widest = 0;
      lines.forEach(function (line) { widest = Math.max(widest, ctx.measureText(line).width); });
      if (widest <= 880) break;
      size -= 2;
    }
    ctx.font = canvasFont(font, size, 600);
    ctx.fillStyle = frame.poemInk || frame.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    lines.forEach(function (line, index) {
      // 两句时往上叠一行，最后一行始终贴着 NOTE_BOTTOM，看起来像在相框底部留言。
      var y = NOTE_BOTTOM - (lines.length - 1 - index) * NOTE_LINE;
      ctx.fillText(line, 540, y);
    });
  }

  function drawPoem(ctx, lines, frame, font, poemTop) {
    if (!lines || !lines.length) return;
    var block = lines.slice(0, 4);
    var size = 46 * font.scale;
    block.forEach(function (line, index) {
      var fontSize = fitFont(ctx, line, 900, size, font, 600);
      ctx.font = canvasFont(font, fontSize, 600);
      ctx.fillStyle = frame.poemInk || frame.ink;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      var y = poemTop + POEM_LINE * index + (block.length === 4 ? 0 : 20);
      ctx.fillText(line, 540, y);
    });
  }

  function drawStamp(ctx, label, frame, font) {
    if (!label) return;
    var size = 28;
    ctx.font = canvasFont(font, size, 600);
    ctx.fillStyle = frame.poemInk || frame.ink;
    ctx.globalAlpha = 0.86;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, 540, STAMP_Y);
    var half = ctx.measureText(label).width / 2;
    drawClock(ctx, 540 - half - 30, STAMP_Y - 1, 12, frame.poemInk || frame.ink);
    ctx.globalAlpha = 1;
  }

  function supportsFilter(ctx) {
    if (typeof ctx.filter !== "string") return false;
    ctx.filter = "grayscale(1)";
    var ok = ctx.filter !== "none";
    ctx.filter = "none";
    return ok;
  }

  function drawPhoto(ctx, image, style) {
    var sx = 0;
    var sy = 0;
    var sw = image.width;
    var sh = image.height;
    var target = PHOTO.w / PHOTO.h;
    var source = sw / sh;
    if (source > target) {
      sw = Math.round(sh * target);
      sx = Math.round((image.width - sw) / 2);
    } else {
      sh = Math.round(sw / target);
      sy = Math.round((image.height - sh) / 2);
    }
    ctx.save();
    roundRect(ctx, PHOTO.x, PHOTO.y, PHOTO.w, PHOTO.h, PHOTO.radius);
    ctx.clip();
    if (style.filter && style.filter !== "none") ctx.filter = style.filter;
    ctx.drawImage(image, sx, sy, sw, sh, PHOTO.x, PHOTO.y, PHOTO.w, PHOTO.h);
    ctx.filter = "none";
    if (style.tint) {
      ctx.globalCompositeOperation = style.tint.mode;
      ctx.globalAlpha = style.tint.alpha;
      ctx.fillStyle = style.tint.color;
      ctx.fillRect(PHOTO.x, PHOTO.y, PHOTO.w, PHOTO.h);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }
    ctx.restore();
  }

  /** 照片读不出来时不要留一块空白：先画相框底色，写明原因，用户知道要换一张。 */
  function drawPhotoPlaceholder(ctx, frame, font) {
    ctx.save();
    roundRect(ctx, PHOTO.x, PHOTO.y, PHOTO.w, PHOTO.h, PHOTO.radius);
    ctx.fillStyle = "rgba(255,255,255,0.16)";
    ctx.fill();
    ctx.fillStyle = frame.ink;
    ctx.font = canvasFont(font, 44);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(_t("照片没读出来"), 540, PHOTO.y + PHOTO.h / 2);
    ctx.restore();
  }

  /** 照片外面的一圈白边：看起来像把照片插进了相框，而不是贴上去的。 */
  function drawPhotoMount(ctx, frame) {
    ctx.save();
    ctx.strokeStyle = frame.photoBorder || "rgba(255,255,255,0.94)";
    ctx.lineWidth = frame.id === "comic" ? 10 : 14;
    ctx.lineJoin = "round";
    roundRect(ctx, PHOTO.x, PHOTO.y, PHOTO.w, PHOTO.h, PHOTO.radius);
    ctx.stroke();
    ctx.globalAlpha = 0.28;
    ctx.strokeStyle = "#1a2233";
    ctx.lineWidth = 2;
    roundRect(ctx, PHOTO.x + 8, PHOTO.y + 8, PHOTO.w - 16, PHOTO.h - 16, PHOTO.radius - 6);
    ctx.stroke();
    ctx.restore();
  }

  /** 把整张纪念卡画进 canvas。canvas 的像素尺寸决定缩放，设计坐标固定 1080×1440。 */
  function render(canvas, options) {
    options = options || {};
    var frame = frameOf(options.frameId);
    var style = styleOf(options.styleId);
    var font = fontOf(options.fontId);
    var poemTop = options.note ? LAYOUT.poemTop : LAYOUT.poemTopWithoutNote;
    var ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(canvas.width / W, canvas.height / H);

    var bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, frame.bg[0]);
    bg.addColorStop(1, frame.bg[1]);
    ctx.fillStyle = bg;
    roundRect(ctx, 0, 0, W, H, 54);
    ctx.fill();

    decorate(ctx, frame, poemTop);
    drawTitle(ctx, options.title, frame, font);
    if (options.image) {
      drawPhoto(ctx, options.image, supportsFilter(ctx) ? style : { tint: style.tint });
      drawPhotoMount(ctx, frame);
    } else {
      drawPhotoPlaceholder(ctx, frame, font);
    }

    drawDivider(ctx, frame);
    drawNote(ctx, options.note, frame, font);
    drawPoem(ctx, options.lines || [], frame, font, poemTop);
    drawStamp(ctx, options.stamp, frame, font);

    ctx.restore();
    return true;
  }

  function loadImage(source) {
    if (root.createImageBitmap) {
      var bitmap = null;
      try {
        bitmap = createImageBitmap(source, { imageOrientation: "from-image" });
      } catch (_) {
        // 有的手机 WebView 直接同步抛错（不是 reject），这里必须自己兜住再退回 <img>
        bitmap = null;
      }
      if (bitmap && typeof bitmap.then === "function") {
        return bitmap.catch(function () { return loadViaTag(source); });
      }
    }
    return loadViaTag(source);
  }

  function loadViaTag(source) {
    var url = null;
    var ready = typeof source === "string" ? Promise.resolve(source) : new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(new Error(_t("照片读不出来"))); };
      reader.readAsDataURL(source);
    });
    return ready.then(function (src) {
      url = src;
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () { resolve(img); };
        img.onerror = function () { reject(new Error(_t("照片读不出来"))); };
        img.src = url;
      });
    });
  }

  /**
   * 预览：立刻画一版，再按「第一级 → 第二级」逐级换字形。
   * 以前是先等字体才画，字体文件大，手机上照片和相框好几秒都看不见，看着就像「照片没预览出来」。
   * 现在两级分开：第一级（打卡弹层一打开就预取）到位后卡片就是手写体，
   * 只有留言里出现第一级没有的字，才会再去补第二级、补完只重画一次。
   */
  function preview(canvas, options) {
    return Promise.resolve(options.image || loadImage(options.source))
      .then(function (image) {
        var merged = Object.assign({}, options, { image: image });
        var sample = sampleOf(merged);
        var drew = render(canvas, merged);
        if (!drew) return merged;
        var steps = Promise.resolve(true);
        if (!faceReady(cardFamily(fontOf(merged.fontId)))) {
          steps = steps.then(function () {
            return ensureCardFont(merged.fontId, sample).then(function (ok) {
              if (ok) render(canvas, merged);
              return ok;
            });
          });
        }
        if (needsCommon(sample) && !faceReady(fontOf(merged.fontId).family)) {
          steps = steps.then(function () {
            return ensureCommonFont(merged.fontId, sample).then(function (ok) {
              if (ok) render(canvas, merged);
              return ok;
            });
          });
        }
        return steps.then(function () {
          return merged;
        });
      });
  }

  /** 导出：始终 1080×1440 的 JPEG，直接上传成打卡照片。 */
  function exportBlob(options) {
    return Promise.resolve(options.image || loadImage(options.source))
      .then(function (image) {
        var merged = Object.assign({}, options, { image: image });
        return waitFonts(merged.fontId, sampleOf(merged)).then(function () {
          var canvas = document.createElement("canvas");
          canvas.width = W;
          canvas.height = H;
          render(canvas, merged);
          return new Promise(function (resolve, reject) {
            canvas.toBlob(function (blob) {
              if (blob) resolve({ blob: blob, width: W, height: H });
              else reject(new Error(_t("这张卡片没画出来")));
            }, "image/jpeg", 0.9);
          });
        });
      });
  }

  root.ChallengeCard = {
    width: W,
    height: H,
    layout: LAYOUT,
    frames: FRAMES,
    styles: STYLES,
    fonts: FONTS,
    classicFonts: classicFonts,
    frameOf: frameOf,
    styleOf: styleOf,
    fontOf: fontOf,
    pickRandom: pickRandom,
    wrapText: wrapText,
    render: render,
    preview: preview,
    warm: warm,
    warmCommon: warmCommon,
    ensureCardFont: ensureCardFont,
    ensureCommonFont: ensureCommonFont,
    needsCommon: needsCommon,
    cardFamily: cardFamily,
    exportBlob: exportBlob,
    loadImage: loadImage
  };
})(typeof window !== "undefined" ? window : globalThis);
