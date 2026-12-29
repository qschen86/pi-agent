/*
 * 心愿挑战岛 —— 本机小诗兜底
 * ------------------------------------------------------------------
 * 小诗优先请智能助手（DeepSeek）按今天的照片相框现写；
 * 断网、限流或服务没配好时用这里按相框主题挑一首现成的四句打油诗，
 * 保证「拍照 → 出卡」永远不卡住。每个主题三首，避免每次都一样。
 */
(function (root) {
  "use strict";

  var VERSES = {
    starlight: [
      ["一闪一闪小星星，", "今天我又向前行。", "心愿装进星光里，", "明天还会亮晶晶。"],
      ["星光洒在小手心，", "一颗一颗亮又新。", "做完事情笑一笑，", "梦里也有小星星。"],
      ["抬头看见满天星，", "眨着眼睛说你行。", "一步一步走下去，", "星光一路陪你行。"]
    ],
    champion: [
      ["今天的我顶呱呱，", "小小皇冠头上拿。", "认真做事不偷懒，", "明天继续向前跨。"],
      ["叮咚一声按快门，", "今日冠军就是我。", "不跟别人比高低，", "只比昨天更出色。"],
      ["奖杯不用别人送，", "自己努力自己赢。", "拍下一张小照片，", "藏进心里的掌声。"]
    ],
    forest: [
      ["小狐狸说早上好，", "蝴蝶围着我舞蹈。", "今天心愿完成了，", "森林送我一朵花。"],
      ["树叶沙沙在鼓掌，", "松鼠偷偷来张望。", "我把小事做得好，", "森林记在小本上。"],
      ["采一朵小小蘑菇，", "装一袋暖暖阳光。", "走过森林这一页，", "明天还有新地方。"],
      ["蘑菇撑着小白伞，", "小鹿轻轻点点头。", "今天的事做完啦，", "回家路上唱着走。"]
    ],
    cosmos: [
      ["小小火箭飞上天，", "星星排队来相见。", "今天任务完成了，", "宇宙给我点个赞。"],
      ["月亮小船摇呀摇，", "载着心愿飘呀飘。", "一步一步向前走，", "银河也会为我笑。"],
      ["戴上头盔去看星，", "行星绕着太阳行。", "我把自己照顾好，", "宇宙说我很机灵。"]
    ],
    comic: [
      ["砰！今天超厉害，", "咻！任务又通关。", "给自己的掌声，", "噼里啪啦响一片。"],
      ["速度线在身后跑，", "气泡里写着我行。", "漫画翻到这一页，", "主角就是我自己。"],
      ["咚的一声打个怪，", "目标乖乖举白旗。", "今天这一格画完，", "明天继续下一集。"]
    ],
    diary: [
      ["撕一小块透明胶，", "把今天粘在本上。", "写下小小一件事，", "长大翻开亮堂堂。"],
      ["拍立得里笑眯眯，", "手账写满小秘密。", "今天的我做到了，", "打个勾勾真神气。"],
      ["纸上画个小太阳，", "旁边写着我做到。", "一页一页攒起来，", "就是我的小骄傲。"]
    ]
  };

  function hash(text) {
    var value = 5381;
    var source = String(text || "");
    for (var i = 0; i < source.length; i += 1) value = (value * 33 + source.charCodeAt(i)) >>> 0;
    return value;
  }

  function themes() {
    return Object.keys(VERSES);
  }

  function pick(theme, variant) {
    var list = VERSES[theme] || VERSES.starlight;
    var index = Math.abs(Math.round(Number(variant) || 0)) % list.length;
    return list[index].slice();
  }

  /** 同一个心愿 + 同一天从同一首开始，换一句就往后轮。 */
  function forWish(theme, wish, dayKey) {
    return pick(theme, hash(String(wish || "") + "|" + String(dayKey || "")));
  }

  /**
   * 服务端小诗的长度与安全校验：四句、每句 4~10 个汉字（与 challenge-poem.ts 同一口径），
   * 不要链接、不要英文长串、不要换行以外的控制字符。
   */
  function parse(text) {
    if (typeof text !== "string") return null;
    var lines = text
      .replace(/```[a-z]*/gi, "")
      .split(/[\r\n]+/)
      .map(function (line) {
        return line
          .replace(/^\s*(?:[-*•·]|\d+[).、]|第[一二三四]句[:：]?)\s*/, "")
          .replace(/[*_`#>]/g, "")
          .trim();
      })
      .filter(function (line) { return /[\u4e00-\u9fff]/.test(line); })
      .slice(0, 4);
    if (lines.length < 4) return null;
    for (var i = 0; i < lines.length; i += 1) {
      var plain = lines[i].replace(/[，。！？、；：,.!?;:]/g, "");
      if (plain.length < 4 || plain.length > 10) return null;
      if (/https?:|www\.|[a-z]{4,}|\d{7,}/i.test(lines[i])) return null;
    }
    return lines;
  }

  root.ChallengePoem = {
    themes: themes,
    pick: pick,
    forWish: forWish,
    parse: parse,
    hash: hash
  };
})(typeof window !== "undefined" ? window : globalThis);
