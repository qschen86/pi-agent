/*
 * 句子侦探社 —— 进度存储
 * ------------------------------------------------------------------
 * 全部存 localStorage 的一个键里（结构见 SCHEMA_VERSION）。
 * localStorage 不可用（file:// 或隐私模式）时自动退化成内存，仍然能玩。
 *
 *   stars[levelId]  0~3 颗星
 *   best[levelId]   最好成绩（答对题数）
 *   cleared         通关过的关卡 id
 *   mistakes[]      上次做错的题（"案件:目标"），"重审错题"用
 */
(function (root) {
  "use strict";

  const KEY = "wd.progress.v1";
  const SCHEMA_VERSION = 1;
  const memory = { text: null };
  let storageOk = true;

  function blank() {
    return {
      version: SCHEMA_VERSION,
      stars: {},
      best: {},
      cleared: [],
      mistakes: [],
      rounds: 0,
      updatedAt: 0,
    };
  }

  function readRaw() {
    try {
      return root.localStorage.getItem(KEY);
    } catch (err) {
      storageOk = false;
      return memory.text;
    }
  }

  function writeRaw(text) {
    memory.text = text;
    try {
      root.localStorage.setItem(KEY, text);
    } catch (err) {
      storageOk = false;
    }
  }

  function normalize(raw) {
    const data = blank();
    if (!raw || typeof raw !== "object") return data;
    if (raw.stars && typeof raw.stars === "object") {
      Object.keys(raw.stars).forEach(function (id) {
        const n = Number(raw.stars[id]);
        if (isFinite(n) && n > 0) data.stars[id] = Math.max(0, Math.min(3, Math.round(n)));
      });
    }
    if (raw.best && typeof raw.best === "object") {
      Object.keys(raw.best).forEach(function (id) {
        const n = Number(raw.best[id]);
        if (isFinite(n) && n > 0) data.best[id] = Math.round(n);
      });
    }
    if (Array.isArray(raw.cleared)) data.cleared = raw.cleared.filter(function (id) {
      return typeof id === "string";
    });
    if (Array.isArray(raw.mistakes)) {
      data.mistakes = raw.mistakes
        .filter(function (m) {
          return m && typeof m.caseId === "string" && typeof m.target === "string";
        })
        .slice(0, 40);
    }
    const rounds = Number(raw.rounds);
    if (isFinite(rounds) && rounds > 0) data.rounds = Math.round(rounds);
    return data;
  }

  function load() {
    let parsed = null;
    try {
      parsed = JSON.parse(readRaw() || "null");
    } catch (err) {
      parsed = null;
    }
    return normalize(parsed);
  }

  let current = load();

  function save(next) {
    current = normalize(next);
    current.updatedAt = Date.now();
    writeRaw(JSON.stringify(current));
    return current;
  }

  /**
   * 记录一局结果。retry=true（错题重审）只更新错题清单，
   * 不动星星和通关记录。
   */
  function report(levelId, stars, correct, mistakes, opts) {
    const data = load();
    if (!(opts && opts.retry)) {
      const prev = data.stars[levelId] || 0;
      const nextStars = Math.max(prev, stars);
      data.stars[levelId] = nextStars;
      data.best[levelId] = Math.max(data.best[levelId] || 0, correct);
      if (nextStars > 0 && data.cleared.indexOf(levelId) < 0) data.cleared.push(levelId);
      data.rounds += 1;
    }
    if (Array.isArray(mistakes)) {
      const seen = {};
      data.mistakes = mistakes
        .map(function (m) {
          return { caseId: m.caseId, target: m.target, levelId: levelId };
        })
        .filter(function (m) {
          const key = m.caseId + ":" + m.target;
          if (seen[key]) return false;
          seen[key] = true;
          return true;
        })
        .slice(0, 20);
    }
    return save(data);
  }

  function clearMistakes() {
    const data = load();
    data.mistakes = [];
    return save(data);
  }

  function reset() {
    return save(blank());
  }

  function totalStars() {
    const data = current || load();
    return Object.keys(data.stars).reduce(function (sum, id) {
      return sum + (data.stars[id] || 0);
    }, 0);
  }

  root.WDStore = {
    KEY: KEY,
    blank: blank,
    normalize: normalize,
    load: load,
    save: save,
    report: report,
    clearMistakes: clearMistakes,
    reset: reset,
    totalStars: totalStars,
    storageOk: function () {
      return storageOk;
    },
    get: function () {
      return current;
    },
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
