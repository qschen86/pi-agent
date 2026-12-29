/*
 * 句子侦探社 —— 主程序
 * ------------------------------------------------------------------
 * 每一题都是同一个循环：
 *   ① 找角色（主语 / 动词 / 宾语）
 *   ② 变身（排成一个问句）
 *   ③ 回放（一句一句讲清楚为什么这样变）
 * 每一关只加一个新难点，见 js/content.js 的 LEVELS。
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  const C = root.WDContent;
  const R = root.WDLogic;
  const A = root.WDAudio;
  const S = root.WDStore;
  const M = root.WDMascot;
  const FX = root.WDFX;

  const screen = document.getElementById("screen");
  const topbar = document.getElementById("topbar");
  const modalRoot = document.getElementById("modalRoot");
  const live = document.getElementById("live");

  FX.init(document.getElementById("fx"), document.getElementById("floats"));

  const ROLES = R.ROLES;
  const MAX_STARS = 3;
  const clamp = function (v, a, b) {
    return Math.min(b, Math.max(a, v));
  };

  function esc(text) {
    return String(text == null ? "" : text).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* ------------------------------------------------------------------
   * 朗读（浏览器自带，不可用时按钮照常在，点了给一句说明）
   * ---------------------------------------------------------------- */
  const speech = (function () {
    const synth = root.speechSynthesis;
    const Utter = root.SpeechSynthesisUtterance;
    return {
      ok: !!(synth && Utter),
      say: function (text) {
        if (!synth || !Utter) return false;
        try {
          synth.cancel();
          const u = new Utter(text);
          u.lang = "en-US";
          u.rate = 0.78;
          u.pitch = 1.05;
          synth.speak(u);
          return true;
        } catch (err) {
          return false;
        }
      },
      stop: function () {
        try {
          synth && synth.cancel();
        } catch (err) {
          /* 忽略 */
        }
      },
    };
  })();

  /* ------------------------------------------------------------------
   * 状态
   * ---------------------------------------------------------------- */
  const state = {
    route: "home",
    level: null,
    retry: false,
    items: [],
    index: 0,
    stage: "mark",
    markStep: 0,
    marks: {},
    tiles: [],
    placed: [],
    errors: 0,
    hinted: false,
    mistakes: [],
    levelErrors: 0,
    levelHinted: false,
    lastMark: -1,
    lastPlaced: -1,
    mood: "idle",
    result: null,
  };

  function currentItem() {
    return state.items[state.index] || null;
  }

  function currentCase() {
    const item = currentItem();
    return item ? C.caseById(item.caseId) : null;
  }

  function currentTarget() {
    const item = currentItem();
    return item ? item.target : "order";
  }

  /* 这道题的"标准答案"：order 用陈述句的词序，其它用问句 */
  function expectedTokens() {
    const kase = currentCase();
    if (currentTarget() === "order") return R.statement(kase).tokens;
    return R.question(kase, currentTarget()).tokens;
  }

  function tileById(id) {
    return (
      state.tiles.filter(function (t) {
        return t.id === id;
      })[0] || null
    );
  }

  /* ------------------------------------------------------------------
   * 页面骨架
   * ---------------------------------------------------------------- */
  function renderTopbar() {
    if (state.route === "play") {
      topbar.innerHTML = "";
      topbar.hidden = true;
      return;
    }
    topbar.hidden = false;
    const data = S.load();
    const stars = Object.keys(data.stars).reduce(function (sum, id) {
      return sum + (data.stars[id] || 0);
    }, 0);
    topbar.innerHTML =
      _th("<button class=\"brand\" data-act=\"home\" aria-label=\"回侦探社\">" +
        "<span class=\"brand__logo\">🕵️</span><span class=\"brand__text\">{brand}</span>" +
        "</button>" +
        "<div class=\"topbar__right\">" +
        "<span class=\"pill pill--star\" aria-label=\"星星 {stars} 颗\">⭐ {v2}</span>" +
        "</div>", { stars, v2: stars, brand: _t("句子侦探社", { _ctx: "short" }) }); // 顶栏放不下全名：英文用短名
  }

  function render() {
    renderTopbar();
    document.body.dataset.route = state.route;
    if (state.route === "home") renderHome();
    else if (state.route === "play") renderPlay();
    else if (state.route === "result") renderResult();
    if (root.PiGameCapsule) root.PiGameCapsule.sync();
  }

  /* ------------------------------------------------------------------
   * 首页
   * ---------------------------------------------------------------- */
  function levelStars(id) {
    const data = S.load();
    return data.stars[id] || 0;
  }

  function starText(n, max) {
    let out = "";
    for (let i = 0; i < max; i++) out += i < n ? "★" : "☆";
    return out;
  }

  function starSpans(n, max) {
    let out = "";
    for (let i = 0; i < max; i++) {
      out += '<span class="' + (i < n ? "is-on" : "is-off") + '">' + (i < n ? "★" : "☆") + "</span>";
    }
    return out;
  }

  function renderHome() {
    const data = S.load();
    const cleared = C.LEVELS.filter(function (l) {
      return (data.stars[l.id] || 0) > 0;
    }).length;
    const total = Object.keys(data.stars).reduce(function (sum, id) {
      return sum + (data.stars[id] || 0);
    }, 0);

    const cards = C.LEVELS.map(function (level) {
      const got = data.stars[level.id] || 0;
      return (
        _th("<button class=\"level-card {v1}\" data-act=\"open-level\" data-id=\"{id}\">" +
          "<span class=\"level-card__top\"><span class=\"level-card__no\">第 {no} 案</span>" +
          "<span class=\"level-card__glyph\">{glyph}</span></span>" +
          "<span class=\"level-card__name\">{v5}</span>" +
          "<span class=\"level-card__teach\">{v6}</span>" +
          "<span class=\"level-card__stars\" aria-label=\"{got} 颗星\">{v8}</span>" +
          "</button>", { v1: got ? "is-cleared" : "", id: level.id, no: level.no, glyph: level.glyph, v5: esc(level.name), v6: esc(level.teach), got, v8: starText(got, MAX_STARS) })
      );
    }).join("");

    const badges = C.BADGES.map(function (b) {
      const on = (data.stars[b.id] || 0) > 0;
      return (
        '<div class="badge ' + (on ? "is-on" : "") + '" title="' + esc(_t(b.how)) + '">' +
        '<span class="badge__glyph">' + b.glyph + "</span>" +
        '<span class="badge__name">' + esc(b.name) + "</span></div>"
      );
    }).join("");

    const retryCount = data.mistakes.length;

    screen.innerHTML =
      _th("<section class=\"page page--home\">" +
        "<div class=\"hero\">" +
        "<div class=\"hero__top\">" +
        "<div class=\"hero__cat\">{v1}</div>" +
        "<div class=\"hero__heads\">" +
        "<p class=\"eyebrow\">英语句子 · 变身小游戏</p>" +
        "<h1>句子侦探社</h1>" +
        "</div>" +
        "</div>" +
        "<p class=\"hero__sub\">每句话里都藏着三个人物。找出它们，再把陈述句变成疑问句——问东西、问人、问是不是！</p>" +
        "<div class=\"hero__pills\">" +
        "<span class=\"pill pill--star\">⭐ {total} 颗星</span>" +
        "<span class=\"pill\">🎖 破了 {cleared} / {length} 个案</span>" +
        "</div>" +
        "</div>" +
        "{v5}" +
        "<div class=\"row-head\"><h2>案件清单</h2>" +
        "<button class=\"ghost-btn\" data-act=\"open-rules\">📕 规则手册</button></div>" +
        "<div class=\"levels\">{cards}</div>" +
        "<div class=\"row-head\"><h2>侦探徽章</h2><span class=\"muted\">通过一案拿一枚</span></div>" +
        "<div class=\"badges\">{badges}</div>" +
        "<p class=\"footnote\">先把第 1 案玩一遍：学会找主语、动词、宾语，后面的变身就简单啦。</p>" +
        "{v8}" +
        "</section>", { v1: M.cat(), total, cleared, length: C.LEVELS.length, v5: retryCount
        ? _th("<button class=\"retry-bar\" data-act=\"start-retry\">🔁 还有 {retryCount} 道错题在等你重审 · 去重审 ▶</button>", { retryCount })
        : "", cards, badges, v8: S.storageOk() ? "" : _th('<p class="footnote footnote--warn">这台设备不能保存进度，换台设备或关掉无痕模式试试。</p>') });
  }

  /* ------------------------------------------------------------------
   * 关卡说明（弹窗）
   * ---------------------------------------------------------------- */
  function showIntro(level) {
    modalRoot.innerHTML =
      _th("<div class=\"modal modal--intro\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"introTitle\">" +
        "<div class=\"intro__top\"><span class=\"case-no\">第 {no} 案</span>" +
        "<span class=\"intro__glyph\">{glyph}</span></div>" +
        "<h2 id=\"introTitle\">{v3}</h2>" +
        "<p class=\"intro__teach\">{v4}</p>" +
        "<p class=\"intro__text\">{v5}</p>" +
        "<div class=\"tip-card\"><span class=\"tip-card__label\">口诀</span><b>{v6}</b></div>" +
        "<div class=\"modal__actions\">" +
        "<button class=\"btn btn--primary\" data-act=\"start-level\" data-id=\"{id}\">开始破案 ▶</button>" +
        "<button class=\"btn btn--ghost\" data-act=\"close-modal\">等一下</button>" +
        "</div></div>", { no: level.no, glyph: level.glyph, v3: esc(level.name), v4: esc(level.teach), v5: esc(level.intro), v6: esc(level.tip), id: level.id });
    syncLayers();
  }

  /* ------------------------------------------------------------------
   * 开一局
   * ---------------------------------------------------------------- */
  function startLevel(levelId) {
    const level = C.levelById(levelId);
    if (!level) return;
    S.load();
    state.route = "play";
    state.level = level;
    state.retry = false;
    state.index = 0;
    state.errors = 0;
    state.levelErrors = 0;
    state.levelHinted = false;
    state.mistakes = [];
    state.items = level.items.map(function (it) {
      return { caseId: it.case, target: it.target || level.target || "order", stages: level.stages.slice() };
    });
    resetItem();
    closeModal();
    render();
    FX.reset();
  }

  function startRetry() {
    const data = S.load();
    if (!data.mistakes.length) return;
    state.route = "play";
    state.level = {
      id: "RETRY",
      no: 0,
      name: _t("错题重审"),
      glyph: "🔁",
      teach: _t("把没做对的那几道再过一遍"),
      stages: ["build"],
      intro: _t("只练错过的题，做对了就翻篇。"),
      tip: _t("慢慢来，先想清楚是问什么，再决定要不要请帮手。"),
    };
    state.retry = true;
    state.index = 0;
    state.errors = 0;
    state.levelErrors = 0;
    state.levelHinted = false;
    state.mistakes = [];
    state.items = data.mistakes.map(function (m) {
      return {
        caseId: m.caseId,
        target: m.target,
        stages: m.target === "order" ? ["order"] : ["build"],
      };
    });
    resetItem();
    closeModal();
    render();
    FX.reset();
  }

  function resetItem() {
    const item = currentItem();
    if (!item) return;
    const kase = C.caseById(item.caseId);
    state.markStep = 0;
    state.marks = {};
    state.placed = [];
    state.errors = 0;
    state.hinted = false;
    state.itemDirty = false;
    state.lastMark = -1;
    state.lastPlaced = -1;
    state.mood = "idle";
    state.stage = item.stages[0];
    if (item.stages[0] === "order") {
      state.tiles = R.shuffle(
        R.statement(kase).tokens.map(function (t, i) {
          return { id: "o" + i, text: t.text, role: t.role, correct: true };
        })
      );
    } else if (item.stages[0] === "build") {
      state.tiles = R.bank(kase, item.target, { hardDecoys: state.level && state.level.hardDecoys });
    } else {
      state.tiles = [];
    }
  }

  function goHome() {
    state.route = "home";
    state.level = null;
    state.items = [];
    speech.stop();
    closeModal();
    render();
    FX.reset();
  }

  /* ------------------------------------------------------------------
   * 闯关页
   * ---------------------------------------------------------------- */
  function promptFor() {
    const item = currentItem();
    if (!item) return "";
    if (state.stage === "mark") return R.MARK_STEPS[state.markStep] ? R.MARK_STEPS[state.markStep].prompt : _t("三个角色都找到了！");
    if (state.stage === "order") return _t("把这几个词按 主语 → 动词 → 宾语 放进格子里。");
    const target = item.target;
    if (target === "object") {
      return R.isThree(currentCase())
        ? _t("把它变成问句：问「对什么」。（主语是一个人 → 帮手用 does）")
        : _t("把它变成问句：问「对什么」。（主语是好几个人 → 帮手用 do）");
    }
    if (target === "subject") return _t("把它变成问句：问「谁」。（想清楚：要不要请帮手？）");
    return _t("把它变成问句：问「是不是」。（答案是 yes 或者 no）");
  }

  function markedRole(i) {
    return state.marks[i] || null;
  }

  function sentenceMarkup() {
    const kase = currentCase();
    const tokens = R.statement(kase).tokens;
    const markMode = state.stage === "mark";
    return tokens
      .map(function (t, i) {
        const marked = markedRole(i);
        const role = marked || (markMode ? null : t.role);
        const cls = "word" + (role ? " word--" + role : "") + (marked ? " is-marked" : "");
        const pop = state.lastMark === i ? " is-pop" : "";
        const tag = role ? '<span class="word__tag">' + ROLES[role].name + "</span>" : "";
        if (markMode) {
          return (
            '<button class="' + cls + pop + '" data-act="mark" data-i="' + i + '" aria-label="' + esc(t.text) + '">' +
            '<span class="word__text">' + esc(t.text) + "</span>" + tag + "</button>"
          );
        }
        return '<span class="' + cls + '"><span class="word__text">' + esc(t.text) + "</span>" + tag + "</span>";
      })
      .join("") + '<span class="word word--punct"><span class="word__text">.</span></span>';
  }

  /** 句子地图：三个位置（主语 / 动词 / 宾语）随找随填，孩子一眼看见句子的骨架 */
  function mapMarkup(caption) {
    const tokens = R.statement(currentCase()).tokens;
    const slots = ["s", "v", "o"].map(function (role) {
      let index = -1;
      for (let i = 0; i < tokens.length; i++) if (tokens[i].role === role) index = i;
      const found = index >= 0 && markedRole(index) === role;
      return (
        '<div class="map__slot map__slot--' + role + (found ? " is-on" : "") + '">' +
        '<span class="map__role">' + ROLES[role].name + "</span>" +
        (found
          ? '<span class="map__word">' + esc(tokens[index].text) + "</span>"
          : '<span class="map__empty">？</span>') +
        "</div>"
      );
    });
    return (
      '<div class="map">' + slots.join("") + "</div>" +
      '<p class="map__caption">' + esc(caption || _t("主语 → 动词 → 宾语：一句话的三个位置")) + "</p>"
    );
  }

  function trayMarkup() {
    const expected = expectedTokens();
    const slots = [];
    for (let i = 0; i < expected.length; i++) {
      const id = state.placed[i];
      const tile = id ? tileById(id) : null;
      const cls =
        "slot" +
        (tile ? " slot--filled" : "") +
        (state.lastPlaced === i ? " is-drop" : "") +
        (tile && tile.correct === false ? " slot--trap" : "");
      slots.push(
        '<button class="' + cls + '" data-act="unplace" data-i="' + i + '"' + (tile ? "" : " disabled") +
          ' aria-label="' + (tile ? _t("拿走 {v1}", { v1: esc(tile.text) }) : _t("第 {v1} 格，还空着", { v1: i + 1 })) + '">' +
          (tile ? '<span class="slot__word">' + esc(tile.text) + "</span>" : '<span class="slot__ghost">·</span>') +
          "</button>"
      );
    }
    const start = state.stage === "order" ? "" : "";
    const end = state.stage === "order" ? "." : "?";
    return (
      '<div class="answer">' +
      '<div class="tray" data-count="' + expected.length + '">' + slots.join("") + "</div>" +
      '<span class="answer__punct">' + end + "</span></div>" +
      '<p class="answer__note">' + (state.stage === "order" ? _t("格子的顺序就是 主语 · 动词 · 宾语") : _t("点错了没关系，词会回到下面。")) + "</p>"
    );
  }

  function bankMarkup() {
    const used = state.placed;
    const left = state.tiles.filter(function (t) {
      return used.indexOf(t.id) < 0;
    });
    return (
      '<div class="bank">' +
      left
        .map(function (t) {
          return '<button class="tile" data-act="place" data-id="' + t.id + '">' + esc(t.text) + "</button>";
        })
        .join("") +
      "</div>"
    );
  }

  function dotsMarkup() {
    const total = state.items.length;
    let out = "";
    for (let i = 0; i < total; i++) {
      const cls = i < state.index ? " is-done" : i === state.index ? " is-now" : "";
      out += '<span class="dot' + cls + '"></span>';
    }
    return _th("<div class=\"dots\" aria-label=\"第 {v1} / {total} 题\">{out}</div>", { v1: state.index + 1, total, out });
  }

  function renderPlay() {
    const item = currentItem();
    if (!item) return;
    const level = state.level;
    const target = item.target;
    const targetInfo = R.TARGETS[state.stage === "order" ? "order" : target] || R.TARGETS.mark;
    const stageLabel = state.stage === "mark" ? _t("找角色") : targetInfo.name;
    let work = "";
    if (state.stage === "mark") {
      const step = R.MARK_STEPS[state.markStep];
      if (step) {
        work =
          _th("<div class=\"ask\">" +
            "<span class=\"ask__glyph\">{glyph}</span>" +
            "<span class=\"ask__label\">现在找：{name}</span>" +
            "</div>" +
            "{v3}", { glyph: ROLES[step.role].glyph, name: ROLES[step.role].name, v3: mapMarkup(step.hint) });
      } else {
        work =
          _th("<div class=\"ask ask--done\">" +
            "<span class=\"ask__glyph\">🎉</span>" +
            "<span class=\"ask__label\">三个角色都找到了！</span>" +
            "</div>" +
            "{v1}", { v1: mapMarkup(_t("主语 + 动词 + 宾语 = 一句完整的话")) });
      }
      work = '<div class="board">' + work + "</div>";
    } else if (state.stage === "order") {
      work = '<div class="build-top">' + trayMarkup() + "</div>" + bankMarkup();
    } else {
      work = '<div class="build-top">' + trayMarkup() + "</div>" + bankMarkup();
    }

    screen.innerHTML =
      _th("<section class=\"page page--play\">" +
        "<div class=\"play-top\">" +
        "<button class=\"icon-btn\" data-act=\"quit\" aria-label=\"退出本关\">‹</button>" +
        "<div class=\"play-top__mid\">" +
        "<span class=\"play-top__level\">{v1} · {v2}</span>" +
        "{v3}" +
        "</div>" +
        "</div>" +
        "<div class=\"case\">" +
        "<div class=\"case__tab\">陈述句</div>" +
        "<div class=\"sentence\">{v4}</div>" +
        "</div>" +
        "<div class=\"coach\">{v5}<p class=\"bubble\">{v6}</p></div>" +
        "<div class=\"work{v7}\">{work}</div>" +
        "{v9}" +
        "<div class=\"play-foot\">" +
        "<button class=\"soft-btn\" data-act=\"speak\">🔊 读一遍</button>" +
        "<button class=\"soft-btn\" data-act=\"hint\">💡 提示</button>" +
        "<button class=\"soft-btn\" data-act=\"restart-item\">↺ 重来</button>" +
        "</div>" +
        "</section>", { v1: state.retry ? _t("错题重审") : _t("第 {no} 案", { no: level.no }), v2: esc(stageLabel), v3: dotsMarkup(), v4: sentenceMarkup(), v5: M.cat({ mood: state.mood }), v6: esc(promptFor()), v7: state.stage === "mark" ? " work--mark" : "", work, v9: state.stage === "mark" ? "" : _th("<p class=\"tip-line\"><b>本关口诀</b>{v1}</p>", { v1: esc(level.tip) }) });
    state.lastMark = -1;
    state.lastPlaced = -1;
  }

  /* ------------------------------------------------------------------
   * 说话（气泡 + 侦探猫表情）
   * ---------------------------------------------------------------- */
  function say(text, tone) {
    const bubble = screen.querySelector(".bubble");
    if (bubble) {
      bubble.textContent = text;
      bubble.classList.remove("is-pop");
      void bubble.offsetWidth;
      bubble.classList.add("is-pop");
    }
    const cat = screen.querySelector(".coach .mascot");
    if (cat) {
      cat.classList.remove("mascot--happy", "mascot--oops", "mascot--think");
      if (tone) cat.classList.add("mascot--" + tone);
    }
    live.textContent = text;
  }

  function shake(el) {
    if (!el) return;
    el.classList.remove("is-shake");
    void el.offsetWidth;
    el.classList.add("is-shake");
  }

  /* ------------------------------------------------------------------
   * ① 找角色
   * ---------------------------------------------------------------- */
  function onMark(index) {
    const kase = currentCase();
    const tokens = R.statement(kase).tokens;
    const step = R.MARK_STEPS[state.markStep];
    if (!step || !tokens[index]) return;
    if (markedRole(index)) {
      say(_t("这块已经找到了，找下一个角色吧。"));
      return;
    }
    if (tokens[index].role !== step.role) {
      state.errors += 1;
      state.mood = "oops";
      A.nope();
      shake(screen.querySelector('.word[data-i="' + index + '"]'));
      say(R.markHint(step.role, tokens[index].role, kase), "oops");
      return;
    }
    state.marks[index] = step.role;
    state.lastMark = index;
    state.markStep += 1;
    A.found(state.markStep);
    FX.burst(screen.querySelector('.word[data-i="' + index + '"]'), _t("找到了！"));
    renderPlay();
    if (state.markStep >= 3) {
      state.mood = "happy";
      setTimeout(function () {
        if (state.route !== "play") return;
        say(_t("三个角色都找到了！"), "happy");
        A.correct();
      }, 260);
      setTimeout(function () {
        if (state.route !== "play") return;
        advanceStage();
      }, 1150);
    } else {
      say(R.MARK_STEPS[state.markStep].prompt);
    }
  }

  function advanceStage() {
    const item = currentItem();
    if (!item) return;
    const idx = item.stages.indexOf(state.stage);
    const next = item.stages[idx + 1];
    if (!next) {
      finishItem();
      return;
    }
    state.stage = next;
    state.placed = [];
    state.lastPlaced = -1;
    state.mood = "idle";
    if (next === "order" || next === "build") {
      const kase = currentCase();
      if (next === "order") {
        state.tiles = R.shuffle(
          R.statement(kase).tokens.map(function (t, i) {
            return { id: "o" + i, text: t.text, role: t.role, correct: true };
          })
        );
      } else {
        state.tiles = R.bank(kase, item.target, { hardDecoys: state.level && state.level.hardDecoys });
      }
    }
    renderPlay();
    A.tap();
  }

  /* ------------------------------------------------------------------
   * ② 变身：拖词进格子
   * ---------------------------------------------------------------- */
  function onPlace(tileId) {
    const tile = tileById(tileId);
    if (!tile) return;
    const expected = expectedTokens();
    if (state.placed.length >= expected.length) return;
    if (tile.correct === false) {
      state.itemDirty = true;
      state.mood = "think";
      A.nope();
      shake(screen.querySelector('.tile[data-id="' + tileId + '"]'));
      say(tile.why || _t("这个词这次用不上。"), "think");
      FX.pop(_t("再想想"), { tone: "warn" });
      return;
    }
    state.placed.push(tileId);
    state.lastPlaced = state.placed.length - 1;
    A.tap();
    renderPlay();
    if (state.placed.length === expected.length) {
      setTimeout(function () {
        if (state.route === "play") checkAnswer();
      }, 260);
    } else {
      say(nextSlotHint());
    }
  }

  function onUnplace(slotIndex) {
    if (state.placed[slotIndex] == null) return;
    const expected = expectedTokens();
    // 拿走一格，后面的词自动往前挤，免得留下空洞
    state.placed.splice(slotIndex, 1);
    state.lastPlaced = -1;
    A.tap();
    renderPlay();
    say(
      state.placed.length >= expected.length
        ? nextSlotHint()
        : _t("拿掉了一个，接着排吧。")
    );
  }

  function nextSlotHint() {
    const expected = expectedTokens();
    const i = state.placed.length;
    const token = expected[i];
    if (!token) return _t("格子满了，看看排出来的句子。");
    if (state.stage === "order") {
      if (token.role === "s") return _t("先放主语：谁在做事情？");
      if (token.role === "v") return _t("再放动词：做了什么？");
      return _t("最后放宾语：对什么做的？");
    }
    if (token.role === "q") return _t("第一个词要先问出来：问东西用 What，问人用 Who。");
    if (token.role === "aux") {
      return R.isThree(currentCase())
        ? _t("接着是帮手：「{text}」是一个人，用 does。", { text: currentCase().s.text })
        : _t("接着是帮手：「{text}」是好几个人，用 do。", { text: currentCase().s.text });
    }
    if (token.role === "s") return _t("然后说「谁」。");
    if (token.role === "v") return _t("动词要用原形（帮手已经把 -s 收走了）。");
    return _t("最后放宾语：对什么。");
  }

  function checkAnswer() {
    const kase = currentCase();
    const target = currentTarget();
    // 排满后 260ms 才判卷；这期间孩子可能已经拿走一个词，别拿半截答案判错
    if (state.placed.length !== expectedTokens().length) return;
    const words = state.placed.map(function (id) {
      return tileById(id).text;
    });
    if (state.stage === "order") {
      const expected = R.statement(kase).tokens.map(function (t) {
        return t.text;
      });
      const ok = words.length === expected.length && words.every(function (w, i) {
        return w === expected[i];
      });
      if (ok) {
        A.correct();
        stepDone();
        return;
      }
      state.errors += 1;
      state.mood = "oops";
      A.retry();
      shake(screen.querySelector(".tray"));
      say(_t("顺序还差一点：一句话的顺序是 主语 → 动词 → 宾语。点格子里的词可以拿出来。"), "oops");
      return;
    }
    const result = R.check(kase, target, words);
    if (result.ok) {
      A.correct();
      stepDone();
      return;
    }
    state.errors += 1;
    state.mood = "oops";
    A.retry();
    shake(screen.querySelector(".tray"));
    say(_t("{message} 点格子里的词可以拿出来重排。", { message: result.message }), "oops");
  }

  function stepDone() {
    state.mood = "happy";
    FX.confetti({ count: 34, y: root.innerHeight * 0.36 });
    say(_t("对了！看看它是怎么变过来的。"), "happy");
    setTimeout(function () {
      if (state.route === "play") showReveal();
    }, 520);
  }

  /* ------------------------------------------------------------------
   * ③ 回放：一句一句讲清楚
   * ---------------------------------------------------------------- */
  let revealTimers = [];

  function clearRevealTimers() {
    revealTimers.forEach(function (t) {
      clearTimeout(t);
    });
    revealTimers = [];
  }

  function showReveal() {
    const item = currentItem();
    if (!item) return;
    const kase = C.caseById(item.caseId);
    const target = item.target;
    const tokens = expectedTokens();
    const isQuestion = target !== "order" && state.stage === "build";
    const steps = isQuestion
      ? R.revealSteps(kase, target)
      : [{ index: 0, caption: _t("主语在最前面。") }, { index: 1, caption: _t("动词在中间。") }, { index: 2, caption: _t("宾语在最后。") }, { caption: _t("主语 + 动词 + 宾语，一句完整的话！") }];

    const wordsHtml = tokens
      .map(function (t, i) {
        return (
          '<span class="word word--' + t.role + ' is-hidden" data-token="' + i + '">' +
          '<span class="word__text">' + esc(t.text) + "</span></span>"
        );
      })
      .join("");

    modalRoot.innerHTML =
      _th("<div class=\"modal modal--reveal\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"revealTitle\">" +
        "<div class=\"reveal__head\">" +
        "<span class=\"stamp\">答对啦</span>" +
        "<h2 id=\"revealTitle\">{v1}</h2>" +
        "</div>" +
        "<div class=\"reveal__sentence\" data-reveal>{wordsHtml}" +
        "<span class=\"word word--punct is-hidden\" data-token=\"p\"><span class=\"word__text\">{v3}</span></span></div>" +
        "<p class=\"reveal__caption\" data-caption>准备好，回放开始……</p>" +
        "<ul class=\"reveal__log\" data-log></ul>" +
        "<div class=\"modal__actions modal__actions--row\">" +
        "<button class=\"soft-btn\" data-act=\"speak-question\">🔊 听一遍</button>" +
        "<button class=\"btn btn--primary\" data-act=\"reveal-next\">{v4}</button>" +
        "</div></div>", { v1: isQuestion ? _t("看它怎么变成问句") : _t("这句话的三个人物"), wordsHtml, v3: isQuestion ? "?" : ".", v4: state.index + 1 >= state.items.length ? _t("看成绩 ▶") : _t("下一题 ▶") });

    const revealBox = modalRoot.querySelector("[data-reveal]");
    const caption = modalRoot.querySelector("[data-caption]");
    const log = modalRoot.querySelector("[data-log]");
    let i = 0;

    function appendLog(step) {
      if (!log) return;
      const li = document.createElement("li");
      if (step.index == null) li.className = "is-final";
      li.textContent = step.caption;
      log.appendChild(li);
      log.scrollTop = log.scrollHeight;
    }

    function playStep() {
      if (i >= steps.length) {
        revealBox.classList.add("is-complete");
        return;
      }
      const step = steps[i];
      caption.textContent = step.caption;
      caption.classList.remove("is-pop");
      void caption.offsetWidth;
      caption.classList.add("is-pop");
      if (step.index != null) {
        const chip = revealBox.querySelector('[data-token="' + step.index + '"]');
        if (chip) chip.classList.remove("is-hidden");
        A.found(i);
      } else {
        const punct = revealBox.querySelector('[data-token="p"]');
        if (punct) punct.classList.remove("is-hidden");
        A.stamp();
        FX.confetti({ count: 40 });
        revealBox.classList.add("is-complete");
      }
      appendLog(step);
      i += 1;
      revealTimers.push(setTimeout(playStep, i === steps.length ? 420 : 880));
    }

    function skipAll() {
      clearRevealTimers();
      while (i < steps.length) {
        const step = steps[i];
        const chip =
          step.index != null
            ? revealBox.querySelector('[data-token="' + step.index + '"]')
            : revealBox.querySelector('[data-token="p"]');
        if (chip) chip.classList.remove("is-hidden");
        appendLog(step);
        i += 1;
      }
      revealBox.classList.add("is-complete");
      caption.textContent = state.revealText;
      A.stamp();
    }

    revealTimers.push(setTimeout(playStep, 420));
    revealBox.addEventListener("click", skipAll);
    state.revealText = isQuestion ? R.question(kase, target).text : R.statement(kase).text;
  }

  function finishItem() {
    const item = currentItem();
    if (!item) return;
    state.levelErrors += state.errors;
    if (state.errors > 0 || state.hinted || state.itemDirty) {
      state.levelHinted = state.levelHinted || state.hinted;
      const exists = state.mistakes.some(function (m) {
        return m.caseId === item.caseId && m.target === item.target;
      });
      if (!exists) state.mistakes.push({ caseId: item.caseId, target: item.target });
    }
    nextItem();
  }

  function nextItem() {
    clearRevealTimers();
    closeModal();
    state.index += 1;
    if (state.index >= state.items.length) {
      finishLevel();
      return;
    }
    resetItem();
    render();
  }

  /* ------------------------------------------------------------------
   * 结算
   * ---------------------------------------------------------------- */
  function starsFor(errors, hinted, total) {
    if (errors === 0 && !hinted) return 3;
    if (errors <= Math.max(1, Math.floor(total / 3))) return 2;
    return 1;
  }

  function finishLevel() {
    const level = state.level;
    const total = state.items.length;
    const correct = total - state.mistakes.length;
    const stars = state.retry ? 0 : starsFor(state.levelErrors, state.levelHinted, total);
    if (state.retry) {
      S.report(level.id, 0, 0, state.mistakes, { retry: true });
    } else {
      S.report(level.id, stars, correct, state.mistakes);
    }
    state.result = {
      levelId: level.id,
      levelNo: level.no,
      name: level.name,
      total: total,
      correct: correct,
      stars: stars,
      retry: state.retry,
      mistakes: state.mistakes.slice(),
    };
    state.route = "result";
    speech.stop();
    render();
    if (stars >= 2) {
      A.fanfare();
      FX.confetti({ count: 70, y: root.innerHeight * 0.3 });
    } else {
      A.star();
    }
    if (stars === 3) {
      setTimeout(function () {
        FX.confetti({ count: 60, y: root.innerHeight * 0.25 });
        A.star();
      }, 420);
    }
  }

  function reviewCard(mistake) {
    const kase = C.caseById(mistake.caseId);
    if (!kase) return "";
    const stmt = R.statement(kase).text;
    const isOrder = mistake.target === "order";
    const answer = isOrder ? R.statement(kase).label : R.question(kase, mistake.target).text;
    const rule = isOrder
      ? _t("一句话的顺序：主语 → 动词 → 宾语。")
      : R.ruleLine(kase, mistake.target);
    return (
      _th("<li class=\"review\">" +
        "<p class=\"review__q\">{v1}</p>" +
        "<p class=\"review__a\"><span>答案</span>{v2}</p>" +
        "<p class=\"review__rule\">{v3}</p>" +
        "</li>", { v1: esc(stmt), v2: esc(answer), v3: esc(rule) })
    );
  }

  /** 同一句话的三种问法：把一关学到的规则收在一张卡上 */
  function formsCard(caseObj) {
    const rows = [
      { label: _t("问东西"), text: R.question(caseObj, "object").text, role: "o" },
      { label: _t("问是不是"), text: R.question(caseObj, "yesno").text, role: "aux" },
    ];
    if (caseObj.s.three) {
      rows.splice(1, 0, { label: _t("问人"), text: R.question(caseObj, "subject").text, role: "s" });
    }
    return (
      _th("<div class=\"forms\">" +
        "<p class=\"forms__title\">同一句话，几种问法</p>" +
        "<p class=\"forms__base\">{v1}</p>" +
        "{v2}" +
        "</div>", { v1: esc(R.statement(caseObj).text), v2: rows
        .map(function (row) {
          return (
            '<div class="forms__row forms__row--' + row.role + '">' +
            '<span class="forms__label">' + row.label + "</span>" +
            '<span class="forms__text">' + esc(row.text) + "</span></div>"
          );
        })
        .join("") })
    );
  }

  function renderResult() {
    const r = state.result;
    if (!r) {
      goHome();
      return;
    }
    const nextLevel = C.LEVELS.filter(function (l) {
      return l.no === r.levelNo + 1;
    })[0];
    const badge = C.BADGES.filter(function (b) {
      return b.id === r.levelId;
    })[0];
    const stars = r.stars;
    const headline = r.retry ? _t("错题审完了") : stars === 3 ? _t("完美破案！") : stars === 2 ? _t("破案啦！") : _t("过案啦！");
    const starsHtml = r.retry ? "" : _th("<div class=\"stars stars--big\" aria-label=\"{stars} 颗星\">{v2}</div>", { stars, v2: starSpans(stars, 3) });

    screen.innerHTML =
      _th("<section class=\"page page--result\">" +
        "<div class=\"result-card\">" +
        "<p class=\"eyebrow\">{v1}</p>" +
        "<h1>{headline}</h1>" +
        "{starsHtml}" +
        "<p class=\"result__score\">一次做对 <b>{correct}</b> / {total} 题</p>" +
        "{v6}" +
        "<div class=\"modal__actions modal__actions--row\">" +
        "{v7}" +
        "</div>" +
        "<div class=\"result__links\">" +
        "<button class=\"soft-btn\" data-act=\"replay-level\" data-id=\"{levelId}\">↺ 再玩一次</button>" +
        "{v9}" +
        "<button class=\"soft-btn\" data-act=\"open-rules\">📕 规则手册</button>" +
        "</div>" +
        "</div>" +
        "{v10}" +
        "{v11}" +
        "</section>", { v1: r.retry ? _t("错题重审") : _t("第 {levelNo} 案 · {v2}", { levelNo: r.levelNo, v2: esc(r.name) }), headline, starsHtml, correct: r.correct, total: r.total, v6: badge && !r.retry && stars > 0
        ? _th("<div class=\"new-badge\"><span>{glyph}</span> 拿到徽章「{v2}」</div>", { glyph: badge.glyph, v2: esc(badge.name) })
        : "", v7: r.retry
        ? _th('<button class="btn btn--primary" data-act="home">回侦探社 ▶</button>')
        : nextLevel
          ? _th("<button class=\"btn btn--primary\" data-act=\"open-level\" data-id=\"{id}\">下一案：{v2} ▶</button>", { id: nextLevel.id, v2: esc(nextLevel.name) })
          : _th('<button class="btn btn--primary" data-act="home">全部破完啦，回侦探社 ▶</button>'), levelId: r.levelId, v9: r.mistakes.length ? _th('<button class="soft-btn" data-act="start-retry">🔁 重审错题</button>') : "", v10: r.mistakes.length
        ? _th("<div class=\"review-wrap\"><h2>这几道再看一眼</h2><ul class=\"reviews\">{v1}</ul></div>", { v1: r.mistakes.map(reviewCard).join("") })
        : _th('<p class="allright">每一道都做对了，侦探猫给你敬个礼 🫡</p>'), v11: r.retry ? "" : formsCard(pickShowcase(r.levelId)) });
  }

  /** 挑一句"能三种都问"的话做结算页的对照卡 */
  function pickShowcase(levelId) {
    const level = C.levelById(levelId);
    if (!level) return C.CASES[0];
    const cases = level.items
      .map(function (it) {
        return C.caseById(it.case);
      })
      .filter(Boolean);
    const three = cases.filter(function (c) {
      return c.s.three;
    });
    return three[0] || cases[0] || C.CASES[0];
  }

  /* ------------------------------------------------------------------
   * 弹窗：规则手册 / 退出确认
   * ---------------------------------------------------------------- */
  function syncLayers() {
    if (root.PiGameCapsule) root.PiGameCapsule.sync();
  }

  let quitTarget = null;
  let quitTrigger = null;
  let closingGame = false;
  let restoringPlay = false;

  function closeModal() {
    clearRevealTimers();
    modalRoot.innerHTML = "";
    quitTarget = null;
    if (quitTrigger && quitTrigger.isConnected) quitTrigger.focus();
    quitTrigger = null;
    syncLayers();
  }

  function showRules() {
    const cards = R.RULE_CARDS.map(function (card) {
      return (
        '<div class="rule">' +
        '<div class="rule__head"><span class="rule__glyph">' + card.glyph + "</span><h3>" + esc(card.title) + "</h3></div>" +
        '<p class="rule__body">' + esc(card.body) + "</p>" +
        '<p class="rule__example">' + esc(card.example) + "</p>" +
        "</div>"
      );
    }).join("");
    modalRoot.innerHTML =
      _th("<div class=\"modal modal--rules\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"rulesTitle\">" +
        "<div class=\"reveal__head\"><span class=\"stamp stamp--soft\">手册</span><h2 id=\"rulesTitle\">规则手册</h2></div>" +
        "<div class=\"rules\">{cards}</div>" +
        "<div class=\"modal__actions\"><button class=\"btn btn--primary\" data-act=\"close-modal\">看完了 ✓</button></div>" +
        "</div>", { cards });
    syncLayers();
  }

  function confirmQuit(target) {
    if (closingGame || quitTarget) return;
    quitTarget = target === "game" ? "game" : "home";
    quitTrigger = document.activeElement;
    modalRoot.innerHTML =
      _th("<div class=\"modal modal--confirm\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"quitTitle\">" +
        "<h2 id=\"quitTitle\">要先走吗？</h2>" +
        "<p>这一案的进度不会保存，不过错题会记下来。</p>" +
        "<div class=\"modal__actions modal__actions--row\">" +
        "<button class=\"btn btn--primary\" data-act=\"close-modal\">继续破案 ▶</button>" +
        "<button class=\"btn btn--ghost\" data-act=\"confirm-quit\">{v1}</button>" +
        "</div></div>", { v1: quitTarget === "game" ? _t("退出小游戏") : _t("退出") });
    syncLayers();
    modalRoot.querySelector('[data-act="close-modal"]').focus();
  }

  // 只在本游戏接入退出保护，共享胶囊仍负责真正关闭与清理历史。
  document.addEventListener("click", function (e) {
    const exit = e.target.closest ? e.target.closest('[data-pi-act="exit"]') : null;
    if (!exit || state.route !== "play") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (root.PiGameCapsule) root.PiGameCapsule.closeMenu();
    confirmQuit("game");
  }, true);

  /* ------------------------------------------------------------------
   * 事件
   * ---------------------------------------------------------------- */
  document.addEventListener("click", function (e) {
    const el = e.target.closest ? e.target.closest("[data-act]") : null;
    if (!el) return;
    A.unlock();
    const act = el.getAttribute("data-act");
    if (act === "toggle-sfx") {
      A.setEnabled(!A.isEnabled());
      if (A.isEnabled()) A.tap();
      renderTopbar();
      const btn = screen.querySelector('[data-act="toggle-sfx"]');
      if (btn) btn.textContent = A.isEnabled() ? "🔊" : "🔇";
      return;
    }
    /* 点别的按钮先停掉朗读，免得叠在一起 */
    if (act !== "speak" && act !== "speak-question") speech.stop();
    switch (act) {
      case "home":
        if (state.route === "play") confirmQuit("home");
        else goHome();
        break;
      case "confirm-quit": {
        const target = quitTarget;
        if (!target || closingGame) break;
        quitTarget = null;
        if (target === "game" && root.PiGameCapsule) {
          closingGame = true;
          speech.stop();
          root.PiGameCapsule.exit();
        } else goHome();
        break;
      }
      case "quit":
        confirmQuit();
        break;
      case "close-modal":
        closeModal();
        break;
      case "open-rules":
        showRules();
        break;
      case "open-level":
        showIntro(C.levelById(el.getAttribute("data-id")));
        break;
      case "start-level":
        startLevel(el.getAttribute("data-id"));
        break;
      case "replay-level":
        startLevel(el.getAttribute("data-id"));
        break;
      case "start-retry":
        startRetry();
        break;
      case "mark":
        if (state.route === "play" && state.stage === "mark") onMark(Number(el.getAttribute("data-i")));
        break;
      case "place":
        if (state.route === "play" && (state.stage === "build" || state.stage === "order")) onPlace(el.getAttribute("data-id"));
        break;
      case "unplace":
        if (state.route === "play" && (state.stage === "build" || state.stage === "order")) onUnplace(Number(el.getAttribute("data-i")));
        break;
      case "reveal-next":
        finishItem();
        break;
      case "restart-item":
        if (state.route === "play") {
          resetItem();
          renderPlay();
          say(promptFor());
        }
        break;
      case "hint":
        useHint();
        break;
      case "speak":
        speakStatement();
        break;
      case "speak-question":
        speakQuestion();
        break;
      default:
        break;
    }
  });

  function speakStatement() {
    const kase = currentCase();
    if (!kase) return;
    if (!speech.say(R.statement(kase).text)) say(_t("这个浏览器不会朗读，没关系，我们继续。"));
  }

  function speakQuestion() {
    if (state.revealText) {
      if (!speech.say(state.revealText)) say(_t("这个浏览器不会朗读，没关系，我们继续。"));
      return;
    }
    const kase = currentCase();
    if (!kase) return;
    const text = currentTarget() === "order" ? R.statement(kase).text : R.question(kase, currentTarget()).text;
    speech.say(text);
  }

  function useHint() {
    const expected = expectedTokens();
    state.hinted = true;
    if (state.stage === "mark") {
      const step = R.MARK_STEPS[state.markStep];
      if (!step) {
        say(_t("三个角色都找到了，马上就开始变身。"));
        return;
      }
      const kase = currentCase();
      const tokens = R.statement(kase).tokens;
      let target = -1;
      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].role === step.role && !markedRole(i)) {
          target = i;
          break;
        }
      }
      const chip = target >= 0 ? screen.querySelector('.word[data-i="' + target + '"]') : null;
      if (chip) chip.classList.add("is-hint");
      say(step.hint + (target >= 0 ? _t(" 看这块发光的词。") : ""), "think");
      A.tap();
      return;
    }
    const i = state.placed.length;
    const token = expected[i];
    if (!token) {
      say(_t("格子已经满了，看看排出来的句子对不对。"));
      return;
    }
    if (state.stage === "order") {
      say(token.role === "s" ? _t("第一格是主语：谁在做事情？") : token.role === "v" ? _t("第二格是动词：做了什么？") : _t("第三格是宾语：对什么做的？"), "think");
    } else if (token.role === "q") {
      say(currentTarget() === "subject" ? _t("要问「谁」，开头用 Who。") : _t("要问东西，开头用 What。"), "think");
    } else if (token.role === "aux") {
      say(
        R.isThree(currentCase())
          ? _t("帮手要看主语：「{text}」是一个人 → does。", { text: currentCase().s.text })
          : _t("帮手要看主语：「{text}」不是一个人 → do。", { text: currentCase().s.text }),
        "think"
      );
    } else if (token.role === "s") {
      say(_t("接着放主语：{mid}。", { mid: currentCase().s.mid }), "think");
    } else if (token.role === "v") {
      say(_t("帮手来了，动词用原形：{base}（不是 {s3}）。", { base: currentCase().v.base, s3: currentCase().v.s3 }), "think");
    } else {
      say(_t("最后放宾语：{text}。", { text: currentCase().o.text }), "think");
    }
    const wanted = token.text;
    const tiles = Array.prototype.slice.call(screen.querySelectorAll(".tile"));
    const hit = tiles.filter(function (t) {
      return t.textContent === wanted && state.placed.indexOf(t.getAttribute("data-id")) < 0;
    })[0];
    if (hit) hit.classList.add("is-hint");
    A.tap();
  }

  /* 键盘：数字键选词？不需要。Esc 关弹窗，方便家长 */
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && modalRoot.innerHTML) closeModal();
  });

  /* ---------------- 右上角胶囊（⋯ 更多 / ✕ 关闭） ----------------
   * 规范见 js/capsule.js（四个小游戏共用）：本游戏答题时先确认，再由胶囊关闭；系统返回逐层退
   *（规则手册 / 关卡介绍 → 结算页 / 破案中 → 回到侦探社首页），回到首页后再返回才退出。 */
  function layerList() {
    // 胶囊先消费已返回的历史层，再恢复答题层并询问，避免在它的退层循环内加层。
    if (restoringPlay) return [];
    const list = [];
    if (state.route !== "home") list.push(function () {
      if (state.route !== "play" || closingGame) { goHome(); return; }
      restoringPlay = true;
      queueMicrotask(function () {
        restoringPlay = false;
        if (state.route === "play") confirmQuit("home");
      });
    });
    if (modalRoot.innerHTML) list.push(closeModal);
    return list;
  }

  function capsuleItems() {
    return [
      {
        icon: A.isEnabled() ? "🔊" : "🔇",
        label: _t("音效"),
        desc: A.isEnabled() ? _t("点击、答对、答错的声音开着") : _t("现在没有声音"),
        on: A.isEnabled(),
        toggle: true,
        run: function () { A.setEnabled(!A.isEnabled()); if (A.isEnabled()) A.tap(); renderTopbar(); }
      },
      { icon: "📕", label: _t("规则手册"), desc: _t("主语、动词、宾语和三种问法"), run: showRules }
    ];
  }

  /* 启动 */
  render();
  function showCapsuleHome() {
    return state.route !== "home" && !modalRoot.innerHTML;
  }

  if (root.PiGameCapsule) root.PiGameCapsule.mount({ items: capsuleItems, layers: layerList, showHome: showCapsuleHome });
})(typeof globalThis !== "undefined" ? globalThis : this);
