/*
 * 句子侦探社 —— 内容数据（纯逻辑，无 DOM 依赖）
 * ------------------------------------------------------------------
 * 一句话拆成三个人物：
 *   主语 S（谁） + 动词 V（做什么） + 宾语 O（对什么）
 * 每一条 case 描述一句陈述句；level 决定这一关练哪种"变身"：
 *   mark   只找角色
 *   order  按 主语→动词→宾语 排队
 *   object 问东西   What + do/does + 谁 + 原形动词？
 *   subject 问人    Who + 动词(s) + 东西？
 *   yesno  问是不是 Do/Does + 谁 + 原形动词 + 东西？
 *
 * 浏览器里以经典脚本加载，挂到 globalThis.WDContent；
 * Node / vitest 用 vm 读同一份源码（见 apps/word-detective/test/*.test.ts）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && typeof root === "object") root.WDContent = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /*
   * 主语。three=true 表示"一个人 / 一样东西"（第三人称单数）：
   * 动词要加 -s，问句要请 does 帮忙。
   * text 用在句首（大写），mid 用在句中（代词要小写）。
   */
  const SUBJECTS = {
    tom: { id: "tom", text: "Tom", mid: "Tom", three: true, glyph: "👦", zh: "汤姆" },
    lily: { id: "lily", text: "Lily", mid: "Lily", three: true, glyph: "👧", zh: "莉莉" },
    ben: { id: "ben", text: "Ben", mid: "Ben", three: true, glyph: "🧒", zh: "本" },
    mum: { id: "mum", text: "Mum", mid: "Mum", three: true, glyph: "👩", zh: "妈妈" },
    dad: { id: "dad", text: "Dad", mid: "Dad", three: true, glyph: "👨", zh: "爸爸" },
    momo: { id: "momo", text: "Momo", mid: "Momo", three: true, glyph: "🐱", zh: "猫猫莫莫" },
    she: { id: "she", text: "She", mid: "she", three: true, glyph: "👩", zh: "她" },
    he: { id: "he", text: "He", mid: "he", three: true, glyph: "🧑", zh: "他" },
    they: { id: "they", text: "They", mid: "they", three: false, glyph: "👨‍👩‍👧", zh: "他们" },
    we: { id: "we", text: "We", mid: "we", three: false, glyph: "🙌", zh: "我们" },
    i: { id: "i", text: "I", mid: "I", three: false, glyph: "🙋", zh: "我" },
    you: { id: "you", text: "You", mid: "you", three: false, glyph: "👉", zh: "你" },
  };

  /* 动词：base 原形，s3 第三人称单数形式 */
  const VERBS = {
    like: { base: "like", s3: "likes", zh: "喜欢", glyph: "💗" },
    eat: { base: "eat", s3: "eats", zh: "吃", glyph: "🍽️" },
    play: { base: "play", s3: "plays", zh: "玩（踢）", glyph: "⚽" },
    read: { base: "read", s3: "reads", zh: "读", glyph: "📖" },
    watch: { base: "watch", s3: "watches", zh: "看", glyph: "📺" },
    drink: { base: "drink", s3: "drinks", zh: "喝", glyph: "🥛" },
    draw: { base: "draw", s3: "draws", zh: "画", glyph: "🎨" },
    make: { base: "make", s3: "makes", zh: "做", glyph: "🪁" },
    sing: { base: "sing", s3: "sings", zh: "唱", glyph: "🎵" },
  };

  /* 宾语：动词后面"对什么" */
  const OBJECTS = {
    apples: { text: "apples", zh: "苹果", glyph: "🍎" },
    music: { text: "music", zh: "音乐", glyph: "🎶" },
    football: { text: "football", zh: "足球", glyph: "⚽" },
    books: { text: "books", zh: "书", glyph: "📚" },
    tv: { text: "TV", zh: "电视", glyph: "📺" },
    fish: { text: "fish", zh: "鱼", glyph: "🐟" },
    milk: { text: "milk", zh: "牛奶", glyph: "🥛" },
    pictures: { text: "pictures", zh: "画", glyph: "🖼️" },
    kites: { text: "kites", zh: "风筝", glyph: "🪁" },
    songs: { text: "songs", zh: "歌", glyph: "🎤" },
    bananas: { text: "bananas", zh: "香蕉", glyph: "🍌" },
    noodles: { text: "noodles", zh: "面条", glyph: "🍜" },
  };

  /** 一副"案件"：主语 + 动词 + 宾语 */
  function makeCase(id, subjectId, verbId, objectId, extra) {
    const s = SUBJECTS[subjectId];
    const v = VERBS[verbId];
    const o = OBJECTS[objectId];
    if (!s || !v || !o) throw new Error("未知的词：" + [subjectId, verbId, objectId].join("/"));
    return { id: id, s: s, v: v, o: o, extra: extra || null };
  }

  const CASES = [
    makeCase("tom-apples", "tom", "like", "apples"),
    makeCase("lily-music", "lily", "like", "music"),
    makeCase("ben-football", "ben", "play", "football"),
    makeCase("mum-books", "mum", "read", "books"),
    makeCase("dad-tv", "dad", "watch", "tv"),
    makeCase("momo-pictures", "momo", "draw", "pictures"),
    makeCase("she-fish", "she", "eat", "fish"),
    makeCase("he-milk", "he", "drink", "milk"),
    makeCase("ben-kites", "ben", "make", "kites"),
    makeCase("lily-songs", "lily", "sing", "songs"),
    makeCase("they-football", "they", "play", "football"),
    makeCase("they-songs", "they", "sing", "songs"),
    makeCase("we-books", "we", "read", "books"),
    makeCase("we-tv", "we", "watch", "tv"),
    makeCase("i-music", "i", "like", "music"),
    makeCase("you-bananas", "you", "eat", "bananas"),
    makeCase("you-noodles", "you", "eat", "noodles"),
    makeCase("dad-milk", "dad", "drink", "milk"),
  ];

  const CASES_BY_ID = {};
  CASES.forEach(function (item) {
    CASES_BY_ID[item.id] = item;
  });

  /*
   * 关卡。stages 说明这一关要做什么；target 是默认的变身目标，
   * 单个 item 可以用 target 覆盖（第 6 关就是这么混着练的）。
   */
  const LEVELS = [
    {
      id: "L1",
      no: 1,
      name: "抓出三个角色",
      glyph: "🔍",
      teach: "主语 · 动词 · 宾语",
      stages: ["mark", "order"],
      intro: "每句英语话里都住着三个角色：谁（主语）、做什么（动词）、对什么（宾语）。先点出它们，再按顺序排好队。",
      tip: "主语在最前面，动词在中间，宾语在最后。",
      items: [
        { case: "tom-apples" },
        { case: "they-football" },
        { case: "lily-music" },
        { case: "mum-books" },
        { case: "i-music" },
        { case: "she-fish" },
      ],
    },
    {
      id: "L2",
      no: 2,
      name: "问东西 · do",
      glyph: "❓",
      teach: "What do they …?",
      stages: ["mark", "build"],
      target: "object",
      intro: "想知道「对什么」？把宾语换成 What 请到最前面，再请帮手 do 来帮忙。主语是好几个人（或者 I / you / we / they）的时候，用 do。",
      tip: "What + do + 谁 + 原形动词？",
      items: [
        { case: "they-football" },
        { case: "we-books" },
        { case: "i-music" },
        { case: "you-bananas" },
        { case: "we-tv" },
        { case: "they-songs" },
      ],
    },
    {
      id: "L3",
      no: 3,
      name: "问东西 · does",
      glyph: "🧐",
      teach: "What does Tom …?",
      stages: ["mark", "build"],
      target: "object",
      intro: "主语是一个人（Tom / he / she / it）的时候，帮手要换成 does。记住：does 一来，动词身上的 -s 就被它收走了，likes 要变回 like。",
      tip: "What + does + 谁 + 原形动词？",
      items: [
        { case: "tom-apples" },
        { case: "lily-music" },
        { case: "ben-football" },
        { case: "mum-books" },
        { case: "dad-tv" },
        { case: "she-fish" },
      ],
    },
    {
      id: "L4",
      no: 4,
      name: "问人 · Who",
      glyph: "🙋",
      teach: "Who likes apples?",
      stages: ["mark", "build"],
      target: "subject",
      intro: "想知道「是谁」？让 Who 直接坐到主语的位置，别的词一个都不用动——不用 do / does，动词的 -s 也不用脱。",
      tip: "Who + 动词(s) + 东西？",
      items: [
        { case: "tom-apples" },
        { case: "dad-tv" },
        { case: "lily-music" },
        { case: "she-fish" },
        { case: "he-milk" },
        { case: "momo-pictures" },
      ],
    },
    {
      id: "L5",
      no: 5,
      name: "问是不是",
      glyph: "👍",
      teach: "Do / Does …?",
      stages: ["mark", "build"],
      target: "yesno",
      intro: "问「是不是」的时候，把帮手 do / does 搬到句子最前面，后面用动词原形。回答只有 Yes 或 No。",
      tip: "Do/Does + 谁 + 原形动词 + 东西？",
      items: [
        { case: "tom-apples" },
        { case: "they-football" },
        { case: "mum-books" },
        { case: "we-tv" },
        { case: "ben-football" },
        { case: "she-fish" },
      ],
    },
    {
      id: "L6",
      no: 6,
      name: "侦探大考",
      glyph: "🏅",
      teach: "三种问句混着来",
      stages: ["mark", "build"],
      target: "object",
      hardDecoys: true,
      intro: "三种问句混在一起：问东西、问人、问是不是。看清楚题目问的是什么，再决定要不要请帮手。",
      tip: "问人就 Who；问东西就 What；问是不是就把 do/does 搬到最前面。",
      items: [
        { case: "ben-kites", target: "object" },
        { case: "lily-music", target: "subject" },
        { case: "you-noodles", target: "yesno" },
        { case: "dad-milk", target: "object" },
        { case: "she-fish", target: "subject" },
        { case: "we-books", target: "yesno" },
        { case: "momo-pictures", target: "object" },
        { case: "he-milk", target: "yesno" },
      ],
    },
  ];

  /* 徽章：通关一关拿一个，名字用小朋友看得懂的说法 */
  const BADGES = [
    { id: "L1", name: "找角色小能手", glyph: "🔍", how: "通过第 1 案" },
    { id: "L2", name: "do 小队队员", glyph: "❓", how: "通过第 2 案" },
    { id: "L3", name: "does 收 s 专家", glyph: "🧐", how: "通过第 3 案" },
    { id: "L4", name: "Who 神探", glyph: "🙋", how: "通过第 4 案" },
    { id: "L5", name: "是不是大王", glyph: "👍", how: "通过第 5 案" },
    { id: "L6", name: "金牌句子侦探", glyph: "🏅", how: "通过第 6 案" },
  ];

  return {
    SUBJECTS: SUBJECTS,
    VERBS: VERBS,
    OBJECTS: OBJECTS,
    CASES: CASES,
    CASES_BY_ID: CASES_BY_ID,
    LEVELS: LEVELS,
    BADGES: BADGES,
    caseById: function (id) {
      return CASES_BY_ID[id] || null;
    },
    levelById: function (id) {
      return LEVELS.filter(function (l) {
        return l.id === id;
      })[0] || null;
    },
  };
});
