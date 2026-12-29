/*
 * 心愿挑战岛 —— 图标小助手（本机兜底）
 * ------------------------------------------------------------------
 * 家长写目标 / 礼物 / 惩罚任务时，图标优先请智能助手按名字现配一个
 * （POST /api/challenge/icon）。断网、限流或服务没配好时，用这里的
 * 关键词表按名字猜一个，让「写名字 → 有图标」永远不卡住；
 * 猜不出来就照实说不出来，不硬塞一个不相关的图标。
 */
(function (root) {
  "use strict";

  // 顺序有意义：越具体越靠前（「背古诗」既像阅读又像背诵，先认古诗）。
  var RULES = [
    [/古诗|背诗|诗词|唐诗/, "📜"],
    [/阅读|读书|看书|绘本|故事|课外书/, "📖"],
    [/写字|练字|书法|生字|抄写|默写/, "✏️"],
    [/口算|算术|数学|计算|奥数/, "🧮"],
    [/英语|单词|听读|朗读|课文/, "🔤"],
    [/跳绳|跑步|运动|锻炼|体育|仰卧/, "🏃"],
    [/游泳/, "🏊"],
    [/钢琴|练琴|乐器|古筝|吉他|小提琴/, "🎹"],
    [/跳舞|舞蹈|芭蕾/, "🩰"],
    [/画画|绘画|美术|涂色/, "🎨"],
    [/拼图|积木|魔方|乐高/, "🧩"],
    [/刷牙|牙齿|齿/, "🦷"],
    [/整理书包|书包|文具|收拾书桌|书桌|整理/, "🎒"],
    [/铺床|叠被|起床|睡觉|早睡|午睡|洗漱/, "🛏️"],
    [/遛狗|喂狗|宠物|小狗/, "🐶"],
    [/浇水|植物|种花|绿植|花草/, "🌱"],
    [/浇花|花/, "🌷"],
    [/扫地|拖地|打扫|洗碗|家务|擦桌/, "🧹"],
    [/水果|苹果|吃饭|蔬菜|喝奶|喝水/, "🍎"],
    [/冰淇淋|雪糕|冰棒/, "🍦"],
    [/电视|动画片|看动画/, "📺"],
    [/玩具|娃娃|毛绒/, "🧸"],
    [/自行车|骑车|滑板车/, "🚲"],
    [/电影|影院/, "🍿"],
    [/游戏|switch|电玩/i, "🎮"],
    [/露营|野营|帐篷/, "🏕️"],
    [/游乐园|门票|动物园|海洋馆/, "🎟️"],
    [/蛋糕|甜点|面包|烘焙/, "🧁"],
    [/足球|篮球|球/, "⚽"],
    [/迟到|赖床|磨蹭|拖拉/, "⏰"],
    [/发脾气|生气|吵架|哭闹/, "😤"],
    [/挑食|不吃饭|偏食/, "🍚"],
    [/手机|平板|看屏幕|电子/, "📱"],
    [/摔门|关门|关门声/, "🚪"],
    [/顶嘴|大声说话|插嘴/, "🗣️"],
    [/袜子|乱丢|乱放/, "🧦"]
  ];

  var segmenter = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter("und", { granularity: "grapheme" }) : null;

  /** 只接受「恰好一个 emoji」：带字母、数字、汉字或多个 emoji 都不算。 */
  function sanitize(value) {
    var text = String(value == null ? "" : value).trim();
    if (!text || text.length > 24) return null;
    if (/[A-Za-z0-9\u4e00-\u9fff#*]/.test(text)) return null;
    if (!/[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(text)) return null;
    if (!segmenter) return null;
    var count = 0;
    var graphemes = segmenter.segment(text);
    for (var part of graphemes) {
      count += 1;
      if (count > 1) return null;
    }
    return count === 1 ? text : null;
  }

  /** 本机关键词表：按名字猜一个图标，猜不到返回 null。 */
  function guess(value) {
    var text = String(value == null ? "" : value);
    if (!text.trim()) return null;
    for (var i = 0; i < RULES.length; i += 1) {
      if (RULES[i][0].test(text)) return RULES[i][1];
    }
    return null;
  }

  root.ChallengeIcon = { guess: guess, sanitize: sanitize };
})(typeof window !== "undefined" ? window : globalThis);
