/*
 * 夜市套圈摊：奖品清单、难度档位与本地存储
 * - 难度决定「辅助瞄准线」的默认开关状态，同时也允许用户随时手动开关覆盖。
 * - 支持预置奖品 + 自由编辑名称、图标、排位（近/中/远）和开关启用。
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  var STORAGE_KEY = "ring-toss-setup-v1";

  var DIFFICULTIES = {
    easy: {
      id: "easy",
      label: _t("新手"),
      desc: _t("默认开辅助落点 · 圈口宽松"),
      defaultAimAssist: true,
      aimStyle: "full", // 完整抛物线 + 预估落地圈
      ringInnerRadius: 8.3,
      hitForgiveness: 1.12,
    },
    standard: {
      id: "standard",
      label: _t("标准"),
      desc: _t("默认关落点线 · 夜市标准圈"),
      defaultAimAssist: false,
      aimStyle: "arc", // 开启后显示中段抛物线，关闭时仅保留出手方向短箭
      ringInnerRadius: 7.4,
      hitForgiveness: 1.0,
    },
    challenge: {
      id: "challenge",
      label: _t("真实"),
      desc: _t("默认无辅助线 · 真实夜市挑战"),
      defaultAimAssist: false,
      aimStyle: "guide", // 开启后仅轻提示，默认完全凭手感
      ringInnerRadius: 6.7,
      hitForgiveness: 0.92,
    },
  };

  var DIFFICULTY_ORDER = ["easy", "standard", "challenge"];

  var RING_PRESETS = [5, 10, 15, 20];

  var ROWS = {
    near: { id: "near", label: _t("近排"), badge: _t("易套"), z: 54, postRadius: 2.7, postHeight: 11.2, color: "#2fa36b" },
    mid: { id: "mid", label: _t("中排"), badge: _t("适中"), z: 118, postRadius: 3.1, postHeight: 12.2, color: "#e68a2e" },
    far: { id: "far", label: _t("远排"), badge: _t("挑战"), z: 184, postRadius: 3.5, postHeight: 13.2, color: "#d94b5a" },
  };

  var EMOJI_CHOICES = [
    "🍬", "🍭", "🍦", "🧋", "🍓", "🧁",
    "🎨", "🧸", "🎁", "📚", "🎬", "🎢",
    "🦄", "🐱", "🎀", "⭐", "🎮", "🏆",
  ];

  // 默认奖品名按中文存（会存进本机设置）；显示时再过 _t()，切换语言不用改存档。
  var DEFAULT_PRIZES = [
    { id: "p-candy", name: "彩虹棒棒糖", emoji: "🍭", row: "near", enabled: true, color: "#ff7a8a" },
    { id: "p-sticker", name: "闪亮贴纸包", emoji: "🎨", row: "near", enabled: true, color: "#4fb3d9" },
    { id: "p-icecream", name: "冰淇淋一支", emoji: "🍦", row: "near", enabled: true, color: "#f6b24d" },
    { id: "p-milk", name: "招牌奶茶杯", emoji: "🧋", row: "mid", enabled: true, color: "#c98b5b" },
    { id: "p-plush", name: "软萌小玩偶", emoji: "🧸", row: "mid", enabled: true, color: "#f09052" },
    { id: "p-book", name: "自选好绘本", emoji: "📚", row: "mid", enabled: true, color: "#68a357" },
    { id: "p-movie", name: "周末电影票", emoji: "🎬", row: "far", enabled: true, color: "#7c6ee6" },
    { id: "p-mystery", name: "神秘大盲盒", emoji: "🎁", row: "far", enabled: true, color: "#e85468" },
    { id: "p-park", name: "游乐园半日游", emoji: "🎢", row: "far", enabled: true, color: "#e89a25" },
  ];

  function clonePrizes(list) {
    return list.map(function (p) {
      return {
        id: String(p.id),
        name: String(p.name),
        emoji: String(p.emoji || "🎁"),
        row: ROWS[p.row] ? p.row : "mid",
        enabled: p.enabled !== false,
        color: String(p.color || "#e87a48"),
      };
    });
  }

  function getDifficulty(id) {
    return DIFFICULTIES[id] || DIFFICULTIES.standard;
  }

  /**
   * 难度切换时，按难度决定辅助瞄准开关的默认开/关。
   */
  function defaultAimAssistForDifficulty(diffId) {
    return !!getDifficulty(diffId).defaultAimAssist;
  }

  function clampRingCount(n) {
    var v = Math.round(Number(n));
    if (!Number.isFinite(v)) return 10;
    return Math.max(1, Math.min(50, v));
  }

  /**
   * 把选中的奖品摆上 3D 摊位（按近/中/远三排自动均匀分布 x 坐标，避免挤在一起）。
   */
  function layoutStallPrizes(selectedPrizes) {
    var buckets = { near: [], mid: [], far: [] };
    (selectedPrizes || []).forEach(function (p) {
      if (p.enabled === false) return;
      var rowKey = ROWS[p.row] ? p.row : "mid";
      buckets[rowKey].push(p);
    });

    var placed = [];
    ["near", "mid", "far"].forEach(function (rowKey) {
      var list = buckets[rowKey];
      var count = list.length;
      if (!count) return;
      var rowMeta = ROWS[rowKey];
      // 越靠后视觉上越宽，可拉大横向间距，中排微错位让后排奖品全无遮挡
      var maxSpan = rowKey === "near" ? 84 : rowKey === "mid" ? 104 : 118;
      var step = count > 1 ? Math.min(44, maxSpan / (count - 1)) : 0;
      var startX = -((count - 1) * step) / 2;

      list.forEach(function (item, idx) {
        var jitterZ = count >= 3 && idx % 2 === 1 ? 3 : 0;
        placed.push({
          id: item.id,
          name: _t(item.name),
          emoji: item.emoji || "🎁",
          row: rowKey,
          rowLabel: rowMeta.label,
          rowBadge: rowMeta.badge,
          color: item.color || rowMeta.color,
          x: startX + idx * step,
          y: 0,
          z: rowMeta.z + jitterZ,
          postRadius: rowMeta.postRadius,
          postHeight: rowMeta.postHeight,
          won: false,
          wonAt: 0,
          wobbleX: 0,
          wobbleZ: 0,
          wobbleVx: 0,
          wobbleVz: 0,
          highlight: 0,
        });
      });
    });

    return placed;
  }

  function defaultSetup() {
    return {
      ringCount: 10,
      difficulty: "standard",
      aimAssist: defaultAimAssistForDifficulty("standard"),
      soundOn: true,
      hapticsOn: true,
      theme: "auto", // auto | light | dark
      prizes: clonePrizes(DEFAULT_PRIZES),
    };
  }

  function loadSetup() {
    var base = defaultSetup();
    try {
      var raw = root.localStorage && root.localStorage.getItem(STORAGE_KEY);
      if (!raw) return base;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return base;
      base.ringCount = clampRingCount(parsed.ringCount);
      if (DIFFICULTIES[parsed.difficulty]) base.difficulty = parsed.difficulty;
      if (typeof parsed.aimAssist === "boolean") base.aimAssist = parsed.aimAssist;
      else base.aimAssist = defaultAimAssistForDifficulty(base.difficulty);
      if (typeof parsed.soundOn === "boolean") base.soundOn = parsed.soundOn;
      if (typeof parsed.hapticsOn === "boolean") base.hapticsOn = parsed.hapticsOn;
      if (parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "auto") base.theme = parsed.theme;
      if (Array.isArray(parsed.prizes) && parsed.prizes.length) {
        base.prizes = clonePrizes(parsed.prizes.slice(0, 18));
      }
    } catch (_) {
      /* 忽略损坏缓存 */
    }
    return base;
  }

  function saveSetup(setup) {
    try {
      if (root.localStorage) {
        root.localStorage.setItem(STORAGE_KEY, JSON.stringify({
          ringCount: clampRingCount(setup.ringCount),
          difficulty: DIFFICULTIES[setup.difficulty] ? setup.difficulty : "standard",
          aimAssist: !!setup.aimAssist,
          soundOn: setup.soundOn !== false,
          hapticsOn: setup.hapticsOn !== false,
          theme: setup.theme || "auto",
          prizes: clonePrizes(setup.prizes || DEFAULT_PRIZES),
        }));
      }
    } catch (_) {
      /* 隐私模式忽略 */
    }
  }

  root.RingTossData = {
    DIFFICULTIES: DIFFICULTIES,
    DIFFICULTY_ORDER: DIFFICULTY_ORDER,
    RING_PRESETS: RING_PRESETS,
    ROWS: ROWS,
    EMOJI_CHOICES: EMOJI_CHOICES,
    DEFAULT_PRIZES: DEFAULT_PRIZES,
    clonePrizes: clonePrizes,
    getDifficulty: getDifficulty,
    defaultAimAssistForDifficulty: defaultAimAssistForDifficulty,
    clampRingCount: clampRingCount,
    layoutStallPrizes: layoutStallPrizes,
    defaultSetup: defaultSetup,
    loadSetup: loadSetup,
    saveSetup: saveSetup,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
