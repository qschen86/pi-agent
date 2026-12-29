/*
 * 句子侦探社 —— 变身规则（纯逻辑，无 DOM 依赖）
 * ------------------------------------------------------------------
 * 一个陈述句 → 三种问句，全部规则都在这里，UI 只负责显示：
 *
 *   object  问东西   What + do/does + 主语 + 原形动词？
 *   subject 问人     Who + 动词(三单) + 宾语？          （不请帮手）
 *   yesno   问是不是 Do/Does + 主语 + 原形动词 + 宾语？
 *
 * 关键规则只有两条：
 *   1) 主语是"一个人"（he / she / it / Tom）→ 用 does；好几个人或 I/you/we/they → 用 do。
 *   2) do / does 出现以后，动词回到原形（likes → like）；
 *      问"谁"的时候 who 自己就是主语，动词的三单形式保持不变。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && typeof root === "object") root.WDLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const TARGETS = {
    mark: {
      id: "mark",
      name: "找角色",
      glyph: "🔍",
      instruction: "点出这句话里的三个角色。",
    },
    order: {
      id: "order",
      name: "排排队",
      glyph: "🧩",
      instruction: "把词按 主语 → 动词 → 宾语 放进格子里。",
    },
    object: {
      id: "object",
      name: "问东西",
      glyph: "❓",
      short: "What …?",
      instruction: "想知道「对什么」，把它变成问句。",
      example: "What does Tom like?",
    },
    subject: {
      id: "subject",
      name: "问人",
      glyph: "🙋",
      short: "Who …?",
      instruction: "想知道「是谁」，把它变成问句。",
      example: "Who likes apples?",
    },
    yesno: {
      id: "yesno",
      name: "问是不是",
      glyph: "👍",
      short: "Do / Does …?",
      instruction: "问「是不是」，把它变成问句。",
      example: "Does Tom like apples?",
    },
  };

  const ROLES = {
    s: { key: "s", name: "主语", ask: "谁做的？", glyph: "🧑", color: "s" },
    v: { key: "v", name: "动词", ask: "做了什么？", glyph: "🏃", color: "v" },
    o: { key: "o", name: "宾语", ask: "对谁 / 对什么？", glyph: "🎯", color: "o" },
    q: { key: "q", name: "疑问词", ask: "问什么？", glyph: "❓", color: "q" },
    aux: { key: "aux", name: "帮手", ask: "do 还是 does？", glyph: "🤝", color: "aux" },
  };

  const MARK_STEPS = [
    { role: "s", prompt: "这句话里，是「谁」在做事情？点出主语。", hint: "主语是做事的那个人或那样东西，一般在句子最前面。" },
    { role: "v", prompt: "他 / 她 / 它「做什么」？点出动词。", hint: "动词是表示动作的词：like、eat、play、read……" },
    { role: "o", prompt: "动作是「对什么」做的？点出宾语。", hint: "宾语跟在动词后面，是动作的对象。" },
  ];

  function label(caseObj) {
    return caseObj.s.text + " " + (caseObj.s.three ? caseObj.v.s3 : caseObj.v.base) + " " + caseObj.o.text;
  }

  /** 陈述句：词块 + 标点 */
  function statement(caseObj) {
    const tokens = [
      { text: caseObj.s.text, role: "s" },
      { text: caseObj.s.three ? caseObj.v.s3 : caseObj.v.base, role: "v" },
      { text: caseObj.o.text, role: "o" },
    ];
    return {
      tokens: tokens,
      text: tokens
        .map(function (t) {
          return t.text;
        })
        .join(" ") + ".",
      label: label(caseObj),
    };
  }

  function isThree(caseObj) {
    return !!caseObj.s.three;
  }

  function auxFor(caseObj) {
    return isThree(caseObj) ? "does" : "do";
  }

  function capital(text) {
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  /** 陈述句 → 问句（target = object / subject / yesno） */
  function question(caseObj, target) {
    const three = isThree(caseObj);
    let tokens;
    if (target === "subject") {
      tokens = [
        { text: "Who", role: "q" },
        { text: caseObj.v.s3, role: "v" },
        { text: caseObj.o.text, role: "o" },
      ];
    } else if (target === "object") {
      tokens = [
        { text: "What", role: "q" },
        { text: three ? "does" : "do", role: "aux" },
        { text: caseObj.s.mid, role: "s" },
        { text: caseObj.v.base, role: "v" },
      ];
    } else if (target === "yesno") {
      tokens = [
        { text: three ? "Does" : "Do", role: "aux" },
        { text: caseObj.s.mid, role: "s" },
        { text: caseObj.v.base, role: "v" },
        { text: caseObj.o.text, role: "o" },
      ];
    } else {
      throw new Error("未知的变身目标：" + target);
    }
    return {
      target: target,
      tokens: tokens,
      text:
        tokens
          .map(function (t) {
            return t.text;
          })
          .join(" ") + "?",
      aux: target === "subject" ? null : auxFor(caseObj),
      hiddenRole: target === "subject" ? "s" : target === "object" ? "o" : null,
    };
  }

  /** 问句顺序口诀（排错时给的那句提示） */
  function orderRule(target) {
    if (target === "object") return "词都选对了，只是顺序要换：What → do/does → 谁 → 原形动词。";
    if (target === "yesno") return "词都选对了，只是顺序要换：Do/Does → 谁 → 原形动词 → 东西。";
    return "词都选对了，只是顺序要换：Who → 动词 → 东西。";
  }

  /*
   * 干扰词：故意放进词库的"陷阱"，孩子一点就学到规则。
   * 每个陷阱都带一句 why，直接当解释用。
   */
  function decoys(caseObj, target) {
    const three = isThree(caseObj);
    const out = [];
    if (target === "subject") {
      out.push({
        text: three ? "does" : "do",
        kind: "aux-on-who",
        why: "问「谁」的时候，Who 自己就站在主语的位置上，不用 do / does 帮忙。",
      });
      out.push({
        text: caseObj.v.base,
        kind: "verb-s-off",
        why: "Who 代替的是一个人，所以动词还是要有 -s：" + caseObj.v.s3 + "。",
      });
    } else {
      out.push({
        text: target === "yesno" ? (three ? "Do" : "Does") : three ? "do" : "does",
        kind: three ? "wrong-aux-pl" : "wrong-aux-three",
        why: three
          ? "主语「" + caseObj.s.text + "」是一个人，帮手要用 does。"
          : "主语「" + caseObj.s.text + "」是好几个人（或者 I / you / we / they），帮手用 do 就好。",
      });
      out.push({
        text: caseObj.v.s3,
        kind: "verb-keeps-s",
        why: "do / does 已经把 -s 收走了，动词要变回原形：" + caseObj.v.base + "。",
      });
    }
    return out;
  }

  /** 疑问词陷阱：问人 / 问东西 别搞混（第 6 关才加） */
  function questionWordTrap(caseObj, target) {
    if (target === "subject") {
      return { text: "What", kind: "wrong-qw", why: "问「谁」要用 Who，What 是问东西的。" };
    }
    if (target === "object") {
      return { text: "Who", kind: "wrong-qw", why: "问东西要用 What，Who 是问人的。" };
    }
    return null;
  }

  function shuffle(list, rng) {
    const rand = rng || Math.random;
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  /** 词库：正确词 + 陷阱词，打乱后给 UI */
  function bank(caseObj, target, opts) {
    const options = opts || {};
    const tokens = question(caseObj, target).tokens;
    const tiles = tokens.map(function (t, i) {
      return { id: "t" + i, text: t.text, role: t.role, correct: true };
    });
    decoys(caseObj, target).forEach(function (d, i) {
      tiles.push({ id: "x" + i, text: d.text, role: null, correct: false, kind: d.kind, why: d.why });
    });
    if (options.hardDecoys) {
      const trap = questionWordTrap(caseObj, target);
      if (trap) tiles.push({ id: "xq", text: trap.text, role: null, correct: false, kind: trap.kind, why: trap.why });
    }
    return shuffle(tiles, options.rng);
  }

  function sameSet(a, b) {
    if (a.length !== b.length) return false;
    const x = a.slice().sort();
    const y = b.slice().sort();
    return x.every(function (item, i) {
      return item === y[i];
    });
  }

  /** 顺序检查时按"第几格该放什么角色"给提示 */
  function slotMessage(caseObj, target, index) {
    const token = question(caseObj, target).tokens[index];
    const n = index + 1;
    if (!token) return "格子已经满了。";
    if (token.role === "q") return "第 " + n + " 格要先问出来：" + token.text + "。";
    if (token.role === "aux") return "第 " + n + " 格放帮手 do / does。";
    if (token.role === "s") return "第 " + n + " 格说「谁」，也就是主语。";
    if (token.role === "v") return "第 " + n + " 格放动词原形。";
    return "第 " + n + " 格放「对什么」，也就是宾语。";
  }

  /** 检查排好的问句；返回 { ok, kind, index, message } */
  function check(caseObj, target, words) {
    const expected = question(caseObj, target).tokens.map(function (t) {
      return t.text;
    });
    if (!words.length) return { ok: false, kind: "empty", message: "先点几个词放进格子里。" };
    for (let i = 0; i < words.length; i++) {
      if (words[i] !== expected[i]) {
        if (sameSet(words, expected)) {
          return { ok: false, kind: "order", index: i, message: orderRule(target) };
        }
        return { ok: false, kind: "slot", index: i, message: slotMessage(caseObj, target, i) };
      }
    }
    if (words.length < expected.length) {
      return {
        ok: false,
        kind: "short",
        message: "还差 " + (expected.length - words.length) + " 个词。",
      };
    }
    return { ok: true, text: question(caseObj, target).text };
  }

  /** 错题卡上那一句规则总结 */
  function ruleLine(caseObj, target) {
    const three = isThree(caseObj);
    if (target === "object") {
      return (
        (three ? "「" + caseObj.s.text + "」是一个人 → 请 does；" : "「" + caseObj.s.text + "」是好几个人 → 用 do；") +
        "does/do 把 -s 收走，动词用原形 " +
        caseObj.v.base +
        "。"
      );
    }
    if (target === "subject") {
      return "问「谁」：Who 顶替主语，不用 do/does，动词保留 " + caseObj.v.s3 + "。";
    }
    if (target === "yesno") {
      return "问「是不是」：把 " + capital(auxFor(caseObj)) + " 搬到最前面，动词用原形 " + caseObj.v.base + "。";
    }
    return "一句话的顺序：主语 → 动词 → 宾语。";
  }

  /** 孩子点错角色时，针对"要什么 / 点到了什么"给一句人话 */
  function markHint(wanted, tappedRole, caseObj) {
    const names = { s: "主语（谁）", v: "动词（做什么）", o: "宾语（对什么）" };
    const words = { s: caseObj.s.text, v: caseObj.s.three ? caseObj.v.s3 : caseObj.v.base, o: caseObj.o.text };
    if (wanted === tappedRole) return "";
    if (wanted === "s") {
      if (tappedRole === "v") return "「" + words.v + "」是动词，是做的事情。我们要找的是做事的那个人。";
      return "「" + words.o + "」是动作的对象。做事的人在句子最前面。";
    }
    if (wanted === "v") {
      if (tappedRole === "s") return "「" + words.s + "」是做事的那个人。动词表示做了什么。";
      return "「" + words.o + "」是宾语。动词夹在主语和宾语中间。";
    }
    if (tappedRole === "s") return "「" + words.s + "」是主语。宾语是动作对谁 / 对什么做的。";
    return "「" + words.v + "」是动词。宾语跟在动词后面。";
  }

  /**
   * 变身回放：一句一句讲清楚"为什么这样变"。
   * steps = [{ index, caption }]，index 是问句里的第几个词。
   */
  function revealSteps(caseObj, target) {
    const three = isThree(caseObj);
    const steps = [];
    if (target === "object") {
      steps.push({ index: 0, caption: "问「对什么」→ What 站到最前面。" });
      steps.push({
        index: 1,
        caption: three
          ? "「" + caseObj.s.text + "」是一个人 → 帮手用 does。"
          : "「" + caseObj.s.text + "」是好几个人 → 帮手用 do。",
      });
      steps.push({ index: 2, caption: "谁？" + caseObj.s.text + "。" });
      steps.push({
        index: 3,
        caption: "does 把 -s 收走了：" + caseObj.v.s3 + " → " + caseObj.v.base + "。",
      });
    } else if (target === "subject") {
      steps.push({ index: 0, caption: "问「谁」→ Who 直接坐到主语的位置上。" });
      steps.push({
        index: 1,
        caption: "Who 代替一个人，动词的 -s 不用脱：" + caseObj.v.s3 + "。",
      });
      steps.push({ index: 2, caption: "剩下的词原地不动。" });
    } else {
      steps.push({
        index: 0,
        caption: "问「是不是」→ 把帮手 " + capital(auxFor(caseObj)) + " 搬到最前面。",
      });
      steps.push({ index: 1, caption: "谁？" + caseObj.s.text + "。" });
      steps.push({
        index: 2,
        caption: "帮手已经把 -s 收走了，动词用原形 " + caseObj.v.base + "。",
      });
      steps.push({ index: 3, caption: "对什么？" + caseObj.o.text + "。" });
    }
    steps.push({ caption: "句号变问号，一句话问出来啦！" });
    return steps;
  }

  /** 规则手册的卡片，用小朋友听得懂的话 */
  const RULE_CARDS = [
    {
      id: "roles",
      glyph: "🔍",
      title: "一句话里的三个人物",
      body: "每句英语话都有三个人物：谁（主语）、做什么（动词）、对什么（宾语）。",
      example: "Tom likes apples. → 谁：Tom · 做什么：likes · 对什么：apples",
    },
    {
      id: "aux",
      glyph: "🤝",
      title: "do / does 是帮手",
      body: "想提问的时候，要请帮手站到前面。主语是一个人（he / she / it / Tom）→ does；是好几个人或 I / you / we / they → do。",
      example: "Does Tom like apples? · Do they play football?",
    },
    {
      id: "eat-s",
      glyph: "🧲",
      title: "does 会吃掉 -s",
      body: "does 一来，它就把动词身上的 -s 收走了，动词要变回原形。所以是 does … like，不是 does … likes。",
      example: "likes → does … like",
    },
    {
      id: "who",
      glyph: "🙋",
      title: "问「谁」不用帮手",
      body: "Who 自己就站在主语的位置上，所以不用 do / does，动词的 -s 也留着。",
      example: "Who likes apples?（不是 Who does like apples?）",
    },
    {
      id: "order",
      glyph: "🧩",
      title: "问句排队的顺序",
      body: "问东西：What + do/does + 谁 + 原形动词？ 问是不是：Do/Does + 谁 + 原形动词 + 东西？ 问人：Who + 动词 + 东西？",
      example: "What does Tom like? · Does Tom like apples? · Who likes apples?",
    },
  ];

  return {
    TARGETS: TARGETS,
    ROLES: ROLES,
    MARK_STEPS: MARK_STEPS,
    RULE_CARDS: RULE_CARDS,
    statement: statement,
    question: question,
    isThree: isThree,
    auxFor: auxFor,
    decoys: decoys,
    bank: bank,
    check: check,
    ruleLine: ruleLine,
    markHint: markHint,
    revealSteps: revealSteps,
    orderRule: orderRule,
    shuffle: shuffle,
    label: label,
  };
});
