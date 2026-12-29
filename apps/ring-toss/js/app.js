/*
 * 夜市套圈摊 · 主控制流
 * 流程：
 *   1. setup-rings  : 先确定要拿多少个圈 + 选难度（难度自动联动辅助瞄准开关，也支持手动开关）
 *   2. setup-prizes : 再确认要套的奖品清单（支持勾选、编辑名称/图标/排位、新增自定义奖品）
 *   3. play         : 全屏 3D 物理套圈摊位（手指上滑控制距离/方向/旋转 + 原生/PWA 物理震动 + 实时战利品）
 *   4. result       : 结算兑奖单（展示本局真正套中拿到的奖品）
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  var Data = root.RingTossData;
  var Physics = root.RingTossPhysics;
  var Haptics = root.RingTossHaptics;
  var AudioFx = root.RingTossAudio;
  var RendererMod = root.RingTossRenderer;

  var doc = root.document;
  var screenEl = doc.getElementById("screen");
  var modalRoot = doc.getElementById("modalRoot");
  var liveEl = doc.getElementById("live");

  var setup = Data.loadSetup();

  var state = {
    route: "setup-rings", // setup-rings | setup-prizes | play | result
    ringsTotal: setup.ringCount,
    ringsLeft: setup.ringCount,
    throwIndex: 0,
    prizes: [],
    wonPrizes: [],
    activeRing: null,
    landedRings: [],
    drag: {
      active: false,
      pointerId: null,
      startX: 0,
      startY: 0,
      currX: 0,
      currY: 0,
      samples: [],
      preview: null,
      grabOffsetX: 0,
      lastTickBucket: 0,
    },
    lootOpen: false,
    editingPrizeId: null,
    addingPrize: false,
    finishTimer: 0,
  };

  var renderer = null;
  var rafId = 0;
  var lastFrameTime = 0;

  function esc(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function announce(msg) {
    if (liveEl) liveEl.textContent = msg;
  }

  function applyTheme() {
    var html = doc.documentElement;
    if (setup.theme === "dark" || setup.theme === "light") {
      html.setAttribute("data-theme", setup.theme);
    } else {
      html.removeAttribute("data-theme");
    }
    var dark = setup.theme === "dark" || (setup.theme === "auto" && root.matchMedia && root.matchMedia("(prefers-color-scheme: dark)").matches);
    var meta = doc.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#14182b" : "#fdf6ec");
  }

  function syncSettings() {
    Haptics.setEnabled(setup.hapticsOn);
    AudioFx.setEnabled(setup.soundOn);
    applyTheme();
    Data.saveSetup(setup);
  }

  function enabledPrizes() {
    return setup.prizes.filter(function (p) { return p.enabled !== false; });
  }

  function setRoute(next) {
    stopLoop();
    clearTimeout(state.finishTimer);
    state.finishTimer = 0;
    state.lootOpen = false;
    state.editingPrizeId = null;
    state.addingPrize = false;
    state.route = next;
    doc.body.setAttribute("data-route", next);
    render();
    if (root.PiGameCapsule) root.PiGameCapsule.sync();
  }

  function startGame() {
    var active = enabledPrizes();
    if (!active.length) {
      announce(_t("请至少保留 1 个奖品"));
      return;
    }
    AudioFx.unlock();
    Haptics.play("grab", 0.55, { fromGesture: true });
    state.ringsTotal = Data.clampRingCount(setup.ringCount);
    state.ringsLeft = state.ringsTotal;
    state.throwIndex = 0;
    state.prizes = Data.layoutStallPrizes(active);
    state.wonPrizes = [];
    state.activeRing = null;
    state.landedRings = [];
    state.drag.active = false;
    state.drag.preview = null;
    setRoute("play");
  }

  function finishGame() {
    Haptics.play("settle", 0.65);
    setRoute("result");
  }

  /* ==================================================================
   * 页面渲染
   * ================================================================== */
  function render() {
    if (state.route === "setup-rings") renderSetupRings();
    else if (state.route === "setup-prizes") renderSetupPrizes();
    else if (state.route === "play") renderPlay();
    else if (state.route === "result") renderResult();
    renderModal();
  }

  function renderStepper(step) {
    return (
      _th("<div class=\"stepper\" role=\"tablist\" aria-label=\"开局准备步骤\">" +
        "<button type=\"button\" class=\"stepper__item{v1}\" data-nav=\"setup-rings\">" +
        "<span class=\"stepper__num\">1</span><span>选圈数</span></button>" +
        "<span class=\"stepper__line\" aria-hidden=\"true\"></span>" +
        "<button type=\"button\" class=\"stepper__item{v2}\" data-nav=\"setup-prizes\">" +
        "<span class=\"stepper__num\">2</span><span>定奖品</span></button>" +
        "</div>", { v1: step === 1 ? " is-active" : " is-done", v2: step === 2 ? " is-active" : "" })
    );
  }

  function renderSetupRings() {
    var diff = Data.getDifficulty(setup.difficulty);
    var hapticChannel = Haptics.detectChannel();
    var hapticTag = hapticChannel === "native" ? _t("原生震动已就绪") : hapticChannel === "pwa" ? _t("网页震动已就绪") : _t("音效与微震已就绪");

    screenEl.innerHTML =
      _th("<div class=\"page page--setup\">" +
        "<header class=\"hero-top\">" +
        "<div class=\"brand-badge\"><span class=\"brand-badge__icon\" aria-hidden=\"true\">⭕</span><div><h1>夜市套圈摊</h1><p>手指上滑控力道 · 套中真的归你</p></div></div>" +
        "</header>" +
        "{v1}" +
        "<section class=\"card card--rings\">" +
        "<div class=\"card__head\"><h2>第一步：这局拿几个圈？</h2><span class=\"chip-soft\">{v2}</span></div>" +
        "<div class=\"ring-counter\">" +
        "<button type=\"button\" class=\"round-btn\" data-ring-delta=\"-1\" aria-label=\"减少 1 个圈\">−</button>" +
        "<div class=\"ring-counter__val\"><strong id=\"ringCountDisplay\">{ringCount}</strong><span>个圈</span></div>" +
        "<button type=\"button\" class=\"round-btn\" data-ring-delta=\"1\" aria-label=\"增加 1 个圈\">+</button>" +
        "</div>" +
        "<div class=\"preset-row\" role=\"group\" aria-label=\"快捷圈数\">" +
        "{v4}" +
        "</div>" +
        "<label class=\"custom-count-row\">" +
        "<span>自定义数量（1–50）</span>" +
        "<input id=\"ringCountInput\" type=\"number\" inputmode=\"numeric\" min=\"1\" max=\"50\" value=\"{v5}\" />" +
        "</label>" +
        "</section>" +
        "<section class=\"card card--diff\">" +
        "<div class=\"card__head\"><h2>难度与辅助瞄准</h2><span class=\"chip-soft\">按难度自动切换</span></div>" +
        "<div class=\"diff-grid\" role=\"radiogroup\" aria-label=\"游戏难度\">" +
        "{v6}" +
        "</div>" +
        "<div class=\"toggle-row\">" +
        "<div class=\"toggle-row__text\">" +
        "<strong>辅助瞄准线</strong>" +
        "<small>{v7}" +
        "</small>" +
        "</div>" +
        "<button type=\"button\" class=\"switch{v8}\" role=\"switch\" aria-checked=\"{v9}\" data-act=\"toggle-aim\" aria-label=\"切换辅助瞄准线\"></button>" +
        "</div>" +
        "</section>" +
        "<div class=\"sticky-foot\">" +
        "<button type=\"button\" class=\"btn-primary btn-lg\" data-nav=\"setup-prizes\">下一步：确认奖品（已选 {length} 件）→</button>" +
        "</div>" +
        "</div>", { v1: renderStepper(1), v2: esc(hapticTag), ringCount: setup.ringCount, v4: Data.RING_PRESETS.map(function (n) {
        return _th("<button type=\"button\" class=\"preset-chip{v1}\" data-ring-preset=\"{n}\">{v3} 个</button>", { v1: setup.ringCount === n ? " is-selected" : "", n, v3: n });
      }).join(""), v5: setup.ringCount, v6: Data.DIFFICULTY_ORDER.map(function (id) {
        var d = Data.DIFFICULTIES[id];
        var sel = setup.difficulty === id;
        return (
          '<button type="button" class="diff-card' + (sel ? " is-selected" : "") + '" role="radio" aria-checked="' + sel + '" data-diff="' + id + '">' +
          "<strong>" + esc(d.label) + "</strong>" +
          "<small>" + esc(d.desc) + "</small>" +
          "</button>"
        );
      }).join(""), v7: setup.aimAssist
        ? (diff.id === "easy" ? _t("显示完整抛物线与预估落地圈") : _t("已手动开启：显示抛物线参考"))
        : (diff.id === "challenge" ? _t("真实手感：完全不显示辅助线") : _t("不剧透落点，仅保留轻方向提示")), v8: setup.aimAssist ? " is-on" : "", v9: !!setup.aimAssist, length: enabledPrizes().length });
  }

  function renderSetupPrizes() {
    var selectedCount = enabledPrizes().length;
    var rowsOrder = ["near", "mid", "far"];

    screenEl.innerHTML =
      _th("<div class=\"page page--setup\">" +
        "<header class=\"hero-top\">" +
        "<div class=\"brand-badge\"><span class=\"brand-badge__icon\" aria-hidden=\"true\">🎁</span><div><h1>确认本局奖品</h1><p>套中哪件就真的拿走哪件</p></div></div>" +
        "</header>" +
        "{v1}" +
        "<section class=\"card card--prizes\">" +
        "<div class=\"card__head\">" +
        "<h2>摊位奖品（已选 {selectedCount} 件）</h2>" +
        "<div class=\"head-actions\">" +
        "<button type=\"button\" class=\"btn-ghost btn-sm\" data-act=\"reset-prizes\">恢复默认</button>" +
        "<button type=\"button\" class=\"btn-soft btn-sm\" data-act=\"add-prize\">+ 自定义</button>" +
        "</div>" +
        "</div>" +
        "{v3}" +
        "</section>" +
        "<div class=\"sticky-foot sticky-foot--split\">" +
        "<button type=\"button\" class=\"btn-secondary\" data-nav=\"setup-rings\">← 改圈数</button>" +
        "<button type=\"button\" class=\"btn-primary btn-lg\" data-act=\"start-game\"{v4}>拿 {ringCount} 个圈开局！</button>" +
        "</div>" +
        "</div>", { v1: renderStepper(2), selectedCount, v3: rowsOrder.map(function (rowKey) {
        var rowMeta = Data.ROWS[rowKey];
        var list = setup.prizes.filter(function (p) { return p.row === rowKey; });
        return (
          '<div class="prize-group">' +
          '<div class="prize-group__head"><span class="row-dot row-dot--' + rowKey + '"></span><strong>' + esc(rowMeta.label) + "</strong><small>" + esc(rowMeta.badge) + "</small></div>" +
          (list.length
            ? '<div class="prize-list">' + list.map(function (p) {
                var on = p.enabled !== false;
                return (
                  _th("<div class=\"prize-item{v1}\">" +
                    "<button type=\"button\" class=\"prize-item__check\" data-toggle-prize=\"{v2}\" aria-pressed=\"{on}\" aria-label=\"切换 {v4}\">" +
                    "<span class=\"check-box\">{v5}</span>" +
                    "<span class=\"prize-item__emoji\" aria-hidden=\"true\">{v6}</span>" +
                    "<span class=\"prize-item__name\">{v7}</span>" +
                    "</button>" +
                    "<button type=\"button\" class=\"prize-item__edit\" data-edit-prize=\"{v8}\" aria-label=\"编辑 {v9}\">编辑</button>" +
                    "</div>", { v1: on ? " is-on" : " is-off", v2: esc(p.id), on, v4: esc(_t(p.name)), v5: on ? "✓" : "", v6: esc(p.emoji), v7: esc(_t(p.name)), v8: esc(p.id), v9: esc(_t(p.name)) })
                );
              }).join("") + "</div>"
            : _th('<p class="empty-row">这一排暂时没有奖品，点右上角「+ 自定义」添加</p>')) +
          "</div>"
        );
      }).join(""), v4: selectedCount ? "" : " disabled", ringCount: setup.ringCount });
  }

  function renderPlay() {
    var diff = Data.getDifficulty(setup.difficulty);
    screenEl.innerHTML =
      _th("<div class=\"arena\">" +
        "<canvas id=\"stage\" class=\"stage-canvas\" aria-label=\"套圈摊位画布\"></canvas>" +
        "<div class=\"hud\">" +
        "<div class=\"hud__left\">" +
        "<div class=\"hud-pill hud-pill--rings\"><span aria-hidden=\"true\">⭕</span><strong id=\"hudRings\">{ringsLeft}</strong><small>/{ringsTotal}</small></div>" +
        "<button type=\"button\" class=\"hud-pill hud-pill--loot\" data-act=\"open-loot\"><span aria-hidden=\"true\">🎁</span><strong id=\"hudWon\">{length}</strong><small>件</small></button>" +
        "<button type=\"button\" class=\"hud-pill hud-pill--aim{v4}\" data-act=\"toggle-aim-live\" aria-pressed=\"{v5}\">" +
        "<span>{v6}</span><em>{v7}</em></button>" +
        "</div>" +
        "</div>" +
        "</div>", { ringsLeft: state.ringsLeft, ringsTotal: state.ringsTotal, length: state.wonPrizes.length, v4: setup.aimAssist ? " is-on" : "", v5: !!setup.aimAssist, v6: esc(diff.label), v7: setup.aimAssist ? _t("辅助开") : _t("无辅助") });

    var canvas = doc.getElementById("stage");
    renderer = RendererMod.createRenderer(canvas);
    renderer.resize();
    Haptics.onShake(function (amount) {
      if (renderer) renderer.addShake(amount);
    });
    bindCanvasGestures(canvas);
    startLoop();
  }

  function renderResult() {
    var won = state.wonPrizes;
    var thrown = state.ringsTotal - state.ringsLeft;
    var rate = thrown > 0 ? Math.round((won.length / thrown) * 100) : 0;

    screenEl.innerHTML =
      _th("<div class=\"page page--result\">" +
        "<section class=\"result-hero\">" +
        "<div class=\"result-hero__badge\" aria-hidden=\"true\">{v1}</div>" +
        "<h1>{v2}</h1>" +
        "<p class=\"result-hero__sub\">本局投出 <b>{thrown}</b> 个圈 · 命中率 <b>{rate}%</b> · {v5}难度</p>" +
        "</section>" +
        "<section class=\"card card--claim\">" +
        "<div class=\"card__head\"><h2>本局实得兑奖清单</h2><span class=\"chip-soft\">{v6}</span></div>" +
        "{v7}" +
        "</section>" +
        "<div class=\"sticky-foot sticky-foot--split\">" +
        "<button type=\"button\" class=\"btn-secondary\" data-nav=\"setup-rings\">重选圈数和奖品</button>" +
        "<button type=\"button\" class=\"btn-primary btn-lg\" data-act=\"start-game\">再来一局！</button>" +
        "</div>" +
        "</div>", { v1: won.length ? "🏆" : "⭕", v2: won.length ? _t("恭喜套中 {length} 件奖品！", { length: won.length }) : _t("差一点点就套中啦！"), thrown, rate, v5: esc(Data.getDifficulty(setup.difficulty).label), v6: won.length ? _t("可照单兑现") : _t("再试一局"), v7: won.length
        ? '<ul class="claim-list">' + won.map(function (p, i) {
            return (
              _th("<li class=\"claim-item\">" +
                "<span class=\"claim-item__idx\">{v1}</span>" +
                "<span class=\"claim-item__emoji\" aria-hidden=\"true\">{v2}</span>" +
                "<div class=\"claim-item__info\"><strong>{v3}</strong><small>{v4} · {v5}</small></div>" +
                "<span class=\"claim-item__tag\">已到手</span>" +
                "</li>", { v1: i + 1, v2: esc(p.emoji), v3: esc(_t(p.name)), v4: esc(p.rowLabel), v5: esc(p.rowBadge) })
            );
          }).join("") + "</ul>"
        : _th('<div class="empty-claim"><p>这一局还没套进奖品柱，试着放慢上滑速度先瞄近排，或打开「新手」难度练练手感！</p></div>') });
  }

  function renderModal() {
    if (!modalRoot) return;
    if (state.lootOpen && state.route === "play") {
      modalRoot.innerHTML =
        _th("<div class=\"sheet-backdrop\" data-act=\"close-modal\"></div>" +
          "<div class=\"sheet\" role=\"dialog\" aria-modal=\"true\" aria-label=\"本局战利品\">" +
          "<div class=\"sheet__head\"><h3>本局已拿到的奖品（{length}）</h3><button type=\"button\" class=\"sheet__close\" data-act=\"close-modal\" aria-label=\"关闭\">✕</button></div>" +
          "{v2}" +
          "</div>", { length: state.wonPrizes.length, v2: state.wonPrizes.length
          ? '<ul class="claim-list">' + state.wonPrizes.map(function (p) {
              return (
                _th("<li class=\"claim-item\">" +
                  "<span class=\"claim-item__emoji\" aria-hidden=\"true\">{v1}</span>" +
                  "<div class=\"claim-item__info\"><strong>{v2}</strong><small>{v3}</small></div>" +
                  "<span class=\"claim-item__tag\">已套中</span>" +
                  "</li>", { v1: esc(p.emoji), v2: esc(_t(p.name)), v3: esc(p.rowLabel) })
              );
            }).join("") + "</ul>"
          : _th('<p class="empty-row">还没有套中奖品，手指从底部塑料圈往上滑试试看！</p>') });
      return;
    }

    if (state.editingPrizeId || state.addingPrize) {
      var target = state.addingPrize
        ? { id: "", name: "", emoji: "🎁", row: "mid" }
        : setup.prizes.find(function (p) { return p.id === state.editingPrizeId; });
      if (!target) { modalRoot.innerHTML = ""; return; }

      modalRoot.innerHTML =
        _th("<div class=\"sheet-backdrop\" data-act=\"close-modal\"></div>" +
          "<form class=\"sheet\" id=\"prizeForm\" role=\"dialog\" aria-modal=\"true\" aria-label=\"{v1}\">" +
          "<div class=\"sheet__head\"><h3>{v2}</h3><button type=\"button\" class=\"sheet__close\" data-act=\"close-modal\" aria-label=\"关闭\">✕</button></div>" +
          "<label class=\"field\"><span>奖品名称</span><input id=\"prizeNameInput\" type=\"text\" maxlength=\"16\" required placeholder=\"例如：乐高小盒 / 多看15分钟动画\" value=\"{v3}\" /></label>" +
          "<div class=\"field\"><span>摆放排位（决定距离和难度）</span>" +
          "<div class=\"row-picker\">" +
          "{v4}" +
          "</div></div>" +
          "<div class=\"field\"><span>选个图标</span>" +
          "<div class=\"emoji-grid\">" +
          "{v5}" +
          "</div></div>" +
          "<input type=\"hidden\" id=\"prizeRowInput\" value=\"{v6}\" />" +
          "<input type=\"hidden\" id=\"prizeEmojiInput\" value=\"{v7}\" />" +
          "<div class=\"sheet__actions\">" +
          "{v8}" +
          "<button type=\"submit\" class=\"btn-primary\">保存奖品</button>" +
          "</div></form>", { v1: state.addingPrize ? _t("添加奖品") : _t("编辑奖品"), v2: state.addingPrize ? _t("添加自定义奖品") : _t("编辑奖品"), v3: esc(_t(target.name)), v4: ["near", "mid", "far"].map(function (rk) {
          var rm = Data.ROWS[rk];
          return '<button type="button" class="row-pick-btn' + (target.row === rk ? " is-selected" : "") + '" data-pick-row="' + rk + '">' + esc(rm.label) + " · " + esc(rm.badge) + "</button>";
        }).join(""), v5: Data.EMOJI_CHOICES.map(function (em) {
          return '<button type="button" class="emoji-btn' + (target.emoji === em ? " is-selected" : "") + '" data-pick-emoji="' + esc(em) + '">' + esc(em) + "</button>";
        }).join(""), v6: esc(target.row), v7: esc(target.emoji), v8: !state.addingPrize && setup.prizes.length > 1
          ? _th("<button type=\"button\" class=\"btn-danger\" data-delete-prize=\"{v1}\">删除</button>", { v1: esc(target.id) })
          : "" });
      return;
    }

    modalRoot.innerHTML = "";
  }

  function updateHud() {
    var rEl = doc.getElementById("hudRings");
    var wEl = doc.getElementById("hudWon");
    if (rEl) rEl.textContent = String(state.ringsLeft);
    if (wEl) wEl.textContent = String(state.wonPrizes.length);
  }

  /* ==================================================================
   * 手势投掷交互（手指从圈往上滑 -> 实时预览与离手发射）
   * ================================================================== */
  function bindCanvasGestures(canvas) {
    function pointOf(ev) {
      var rect = canvas.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top, t: performance.now() };
    }

    canvas.addEventListener("pointerdown", function (ev) {
      if (state.route !== "play" || state.activeRing || state.ringsLeft <= 0) return;
      var pt = pointOf(ev);
      var size = renderer.getSize();
      // 底部 42% 区域都允许起手握圈，方便单手拇指操作
      if (pt.y < size.height * 0.56) return;

      AudioFx.unlock();
      try { canvas.setPointerCapture(ev.pointerId); } catch (_) { /* ignore */ }

      state.drag.active = true;
      state.drag.pointerId = ev.pointerId;
      state.drag.startX = pt.x;
      state.drag.startY = pt.y;
      state.drag.currX = pt.x;
      state.drag.currY = pt.y;
      state.drag.samples = [pt];
      state.drag.preview = null;
      state.drag.grabOffsetX = Math.max(-1, Math.min(1, (pt.x - size.width * 0.5) / (size.width * 0.34)));
      state.drag.lastTickBucket = 0;

      Haptics.play("grab", 0.45, { fromGesture: true });
      AudioFx.playTick();
    });

    canvas.addEventListener("pointermove", function (ev) {
      if (!state.drag.active || ev.pointerId !== state.drag.pointerId) return;
      var pt = pointOf(ev);
      state.drag.currX = pt.x;
      state.drag.currY = pt.y;
      state.drag.samples.push(pt);
      if (state.drag.samples.length > 24) state.drag.samples.shift();

      var size = renderer.getSize();
      state.drag.preview = Physics.previewLaunchFromDrag(
        { x: state.drag.startX, y: state.drag.startY, t: state.drag.samples[0].t },
        pt,
        state.drag.samples,
        { viewportHeight: size.height, viewportWidth: size.width, grabOffsetX: state.drag.grabOffsetX }
      );

      // 拉动跨越力度刻度时给细微阻尼反馈
      if (state.drag.preview) {
        var bucket = Math.floor(state.drag.preview.power * 4);
        if (bucket > state.drag.lastTickBucket) {
          state.drag.lastTickBucket = bucket;
          Haptics.play("tick", 0.25 + bucket * 0.14);
        }
      }
    });

    function releasePointer(ev) {
      if (!state.drag.active || ev.pointerId !== state.drag.pointerId) return;
      var pt = pointOf(ev);
      state.drag.samples.push(pt);
      state.drag.active = false;
      state.drag.pointerId = null;

      var size = renderer.getSize();
      var launch = Physics.computeLaunchFromSwipe(state.drag.samples, {
        viewportHeight: size.height,
        viewportWidth: size.width,
        grabOffsetX: state.drag.grabOffsetX,
      });
      state.drag.preview = null;

      if (!launch) return;
      launchRing(launch);
    }

    canvas.addEventListener("pointerup", releasePointer);
    canvas.addEventListener("pointercancel", function (ev) {
      if (state.drag.active && ev.pointerId === state.drag.pointerId) {
        state.drag.active = false;
        state.drag.preview = null;
      }
    });
  }

  function launchRing(launch) {
    var diff = Data.getDifficulty(setup.difficulty);
    state.ringsLeft = Math.max(0, state.ringsLeft - 1);
    var ring = Physics.createRing(launch, {
      ringInnerRadius: diff.ringInnerRadius,
      hitForgiveness: diff.hitForgiveness,
      colorIndex: state.throwIndex,
    });
    state.throwIndex += 1;
    state.activeRing = ring;
    updateHud();

    // 投掷瞬间震动 + 破风音效
    Haptics.play("throw", 0.3 + launch.power * 0.7, { fromGesture: true });
    AudioFx.playWhoosh(0.35 + launch.power * 0.65);
  }

  /* ==================================================================
   * 主循环与物理事件分发
   * ================================================================== */
  function handlePhysicsEvents(events) {
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.type === "hit") {
        Haptics.play("hit", ev.intensity);
        AudioFx.playClack(ev.intensity);
        if (renderer) {
          renderer.spawnSparks(ev.x, ev.y, ev.z, "#ffd166", 10, false);
          if (ev.intensity > 0.55) renderer.addCallout(ev.x, ev.y, ev.z, _t("咚！碰边了"), "hit");
        }
      } else if (ev.type === "bounce") {
        Haptics.play("bounce", ev.intensity);
        AudioFx.playBounce(ev.intensity);
      } else if (ev.type === "settle") {
        Haptics.play("settle", ev.intensity);
        AudioFx.playSettle();
      } else if (ev.type === "win") {
        Haptics.play("win", 1.0);
        AudioFx.playWin();
        var prize = state.prizes.find(function (p) { return p.id === ev.prizeId; });
        if (prize) {
          state.wonPrizes.push(prize);
          updateHud();
          announce(_t("套中啦！{name}", { name: _t(prize.name) }));
        }
        if (renderer) {
          renderer.spawnSparks(ev.x, ev.y + 10, ev.z, "#ffd166", 34, true);
          renderer.addCallout(ev.x, ev.y + 6, ev.z, _t("🎯 套中「{v1}」！", { v1: ev.prizeName || _t("奖品") }), "win");
        }
        archiveActiveRing();
      } else if (ev.type === "miss") {
        archiveActiveRing();
      }
    }
  }

  function archiveActiveRing() {
    if (!state.activeRing) return;
    var done = state.activeRing;
    state.activeRing = null;
    state.landedRings.push(done);
    // 摊位上保留最近 8 个落地的圈，较早的淡出保持画面整洁
    if (state.landedRings.length > 8) state.landedRings.shift();
    state.landedRings.forEach(function (r, idx, arr) {
      r.fadeAlpha = idx < arr.length - 5 ? 0.5 : 1;
    });

    var remainingPrizes = state.prizes.filter(function (p) { return !p.won; }).length;
    if (state.ringsLeft <= 0 || remainingPrizes === 0) {
      clearTimeout(state.finishTimer);
      state.finishTimer = setTimeout(function () {
        if (state.route === "play") finishGame();
      }, 1150);
    }
  }

  function startLoop() {
    stopLoop();
    lastFrameTime = performance.now();
    function frame(now) {
      rafId = root.requestAnimationFrame(frame);
      var dt = Math.min(0.04, Math.max(0.001, (now - lastFrameTime) / 1000));
      lastFrameTime = now;

      if (state.activeRing) {
        var events = Physics.stepRing(state.activeRing, state.prizes, dt);
        handlePhysicsEvents(events);
      }
      Physics.stepPrizes(state.prizes, dt);
      if (renderer) {
        renderer.updateEffects(dt);
        renderer.render({
          prizes: state.prizes,
          activeRing: state.activeRing,
          landedRings: state.landedRings,
          ringsLeft: state.ringsLeft,
          throwIndex: state.throwIndex,
          drag: state.drag,
          difficulty: Data.getDifficulty(setup.difficulty),
          aimAssist: setup.aimAssist,
        });
      }
    }
    rafId = root.requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (rafId) {
      root.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  /* ==================================================================
   * 全局事件委托（无内联 onclick，严格符合 CSP）
   * ================================================================== */
  doc.addEventListener("click", function (ev) {
    var target = ev.target && ev.target.closest ? ev.target.closest("button, [data-act], [data-nav], [data-ring-preset], [data-ring-delta], [data-diff], [data-toggle-prize], [data-edit-prize], [data-delete-prize], [data-pick-row], [data-pick-emoji]") : null;
    if (!target) return;

    if (target.hasAttribute("data-nav")) {
      var dest = target.getAttribute("data-nav");
      Haptics.play("tick", 0.35, { fromGesture: true });
      AudioFx.playTick();
      setRoute(dest);
      return;
    }

    if (target.hasAttribute("data-ring-preset")) {
      setup.ringCount = Data.clampRingCount(target.getAttribute("data-ring-preset"));
      syncSettings();
      Haptics.play("tick", 0.4, { fromGesture: true });
      AudioFx.playTick();
      render();
      return;
    }

    if (target.hasAttribute("data-ring-delta")) {
      setup.ringCount = Data.clampRingCount(setup.ringCount + Number(target.getAttribute("data-ring-delta")));
      syncSettings();
      Haptics.play("tick", 0.35, { fromGesture: true });
      AudioFx.playTick();
      render();
      return;
    }

    if (target.hasAttribute("data-diff")) {
      var diffId = target.getAttribute("data-diff");
      setup.difficulty = diffId;
      // 核心规则：切换难度时，按难度自动更新辅助瞄准开关的默认开/关状态
      setup.aimAssist = Data.defaultAimAssistForDifficulty(diffId);
      syncSettings();
      Haptics.play("tick", 0.45, { fromGesture: true });
      AudioFx.playTick();
      render();
      return;
    }

    if (target.hasAttribute("data-toggle-prize")) {
      var pid = target.getAttribute("data-toggle-prize");
      var item = setup.prizes.find(function (p) { return p.id === pid; });
      if (item) {
        item.enabled = item.enabled === false;
        syncSettings();
        Haptics.play("tick", 0.35, { fromGesture: true });
        render();
      }
      return;
    }

    if (target.hasAttribute("data-edit-prize")) {
      state.editingPrizeId = target.getAttribute("data-edit-prize");
      state.addingPrize = false;
      renderModal();
      if (root.PiGameCapsule) root.PiGameCapsule.sync();
      return;
    }

    if (target.hasAttribute("data-delete-prize")) {
      var delId = target.getAttribute("data-delete-prize");
      setup.prizes = setup.prizes.filter(function (p) { return p.id !== delId; });
      state.editingPrizeId = null;
      syncSettings();
      render();
      if (root.PiGameCapsule) root.PiGameCapsule.sync();
      return;
    }

    if (target.hasAttribute("data-pick-row")) {
      var rk = target.getAttribute("data-pick-row");
      var hiddenRow = doc.getElementById("prizeRowInput");
      if (hiddenRow) hiddenRow.value = rk;
      modalRoot.querySelectorAll("[data-pick-row]").forEach(function (el) {
        el.classList.toggle("is-selected", el.getAttribute("data-pick-row") === rk);
      });
      return;
    }

    if (target.hasAttribute("data-pick-emoji")) {
      var em = target.getAttribute("data-pick-emoji");
      var hiddenEm = doc.getElementById("prizeEmojiInput");
      if (hiddenEm) hiddenEm.value = em;
      modalRoot.querySelectorAll("[data-pick-emoji]").forEach(function (el) {
        el.classList.toggle("is-selected", el.getAttribute("data-pick-emoji") === em);
      });
      return;
    }

    var act = target.getAttribute("data-act");
    if (act === "toggle-aim") {
      setup.aimAssist = !setup.aimAssist;
      syncSettings();
      Haptics.play("tick", 0.4, { fromGesture: true });
      render();
    } else if (act === "toggle-aim-live") {
      setup.aimAssist = !setup.aimAssist;
      syncSettings();
      Haptics.play("tick", 0.4, { fromGesture: true });
      target.classList.toggle("is-on", setup.aimAssist);
      target.setAttribute("aria-checked", String(setup.aimAssist));
      target.setAttribute("aria-pressed", String(setup.aimAssist));
      var emTag = target.querySelector("em");
      if (emTag) emTag.textContent = setup.aimAssist ? _t("辅助开") : _t("无辅助");
    } else if (act === "add-prize") {
      state.addingPrize = true;
      state.editingPrizeId = null;
      renderModal();
      if (root.PiGameCapsule) root.PiGameCapsule.sync();
    } else if (act === "reset-prizes") {
      setup.prizes = Data.clonePrizes(Data.DEFAULT_PRIZES);
      syncSettings();
      Haptics.play("tick", 0.4, { fromGesture: true });
      render();
    } else if (act === "start-game") {
      startGame();
    } else if (act === "open-loot") {
      state.lootOpen = true;
      renderModal();
      if (root.PiGameCapsule) root.PiGameCapsule.sync();
    } else if (act === "close-modal") {
      state.lootOpen = false;
      state.editingPrizeId = null;
      state.addingPrize = false;
      renderModal();
      if (root.PiGameCapsule) root.PiGameCapsule.sync();
    }
  });

  doc.addEventListener("input", function (ev) {
    if (ev.target && ev.target.id === "ringCountInput") {
      var raw = ev.target.value;
      if (!raw) return;
      setup.ringCount = Data.clampRingCount(raw);
      syncSettings();
      var disp = doc.getElementById("ringCountDisplay");
      if (disp) disp.textContent = String(setup.ringCount);
      screenEl.querySelectorAll("[data-ring-preset]").forEach(function (btn) {
        btn.classList.toggle("is-selected", Number(btn.getAttribute("data-ring-preset")) === setup.ringCount);
      });
    }
  });

  doc.addEventListener("submit", function (ev) {
    if (!ev.target || ev.target.id !== "prizeForm") return;
    ev.preventDefault();
    var nameInput = doc.getElementById("prizeNameInput");
    var rowInput = doc.getElementById("prizeRowInput");
    var emojiInput = doc.getElementById("prizeEmojiInput");
    var name = (nameInput && nameInput.value || "").trim();
    if (!name) return;
    var row = (rowInput && rowInput.value) || "mid";
    var emoji = (emojiInput && emojiInput.value) || "🎁";

    if (state.addingPrize) {
      setup.prizes.push({
        id: "p-custom-" + Date.now(),
        name: name.slice(0, 16),
        emoji: emoji,
        row: row,
        enabled: true,
        color: Data.ROWS[row] ? Data.ROWS[row].color : "#e87a48",
      });
    } else {
      var found = setup.prizes.find(function (p) { return p.id === state.editingPrizeId; });
      if (found) {
        // 没改名字（输入框里是默认奖品名的译文）就保留存档里的原文，切回中文时仍显示中文
        if (name !== _t(found.name)) found.name = name.slice(0, 16);
        found.row = row;
        found.emoji = emoji;
        found.enabled = true;
      }
    }
    state.addingPrize = false;
    state.editingPrizeId = null;
    syncSettings();
    Haptics.play("tick", 0.45, { fromGesture: true });
    render();
    if (root.PiGameCapsule) root.PiGameCapsule.sync();
  });

  root.addEventListener("resize", function () {
    if (renderer && state.route === "play") renderer.resize();
  });

  if (root.matchMedia) {
    var mq = root.matchMedia("(prefers-color-scheme: dark)");
    if (mq.addEventListener) mq.addEventListener("change", applyTheme);
  }

  /* ==================================================================
   * 胶囊菜单与页内返回栈
   * ================================================================== */
  function mountCapsule() {
    if (!root.PiGameCapsule) return;
    root.PiGameCapsule.mount({
      items: function () {
        var ch = Haptics.detectChannel();
        var chLabel = ch === "native" ? _t("原生 App 震动引擎") : ch === "pwa" ? _t("PWA 浏览器震动") : _t("音效与画面微震");
        var list = [
          {
            icon: "📳",
            label: _t("震动触感"),
            desc: chLabel,
            on: setup.hapticsOn,
            toggle: true,
            run: function () {
              setup.hapticsOn = !setup.hapticsOn;
              syncSettings();
              if (setup.hapticsOn) Haptics.play("hit", 0.65, { fromGesture: true });
            },
          },
          {
            icon: "🔊",
            label: _t("物理音效"),
            desc: _t("甩圈风声与撞击清脆声"),
            on: setup.soundOn,
            toggle: true,
            run: function () {
              setup.soundOn = !setup.soundOn;
              syncSettings();
              if (setup.soundOn) AudioFx.playClack(0.6);
            },
          },
          {
            icon: "🎯",
            label: _t("辅助瞄准线"),
            desc: _t("当前难度：{label}", { label: Data.getDifficulty(setup.difficulty).label }),
            on: setup.aimAssist,
            toggle: true,
            run: function () {
              setup.aimAssist = !setup.aimAssist;
              syncSettings();
              if (state.route !== "play") render();
              else {
                var btn = doc.querySelector('[data-act="toggle-aim-live"]');
                if (btn) {
                  btn.classList.toggle("is-on", setup.aimAssist);
                  var emTag = btn.querySelector("em");
                  if (emTag) emTag.textContent = setup.aimAssist ? _t("辅助开") : _t("无辅助");
                }
              }
            },
          },
          {
            icon: "🌓",
            label: _t("外观主题"),
            desc: setup.theme === "auto" ? _t("跟随系统") : setup.theme === "dark" ? _t("星光夜市（深色）") : _t("晴日集市（浅色）"),
            run: function () {
              setup.theme = setup.theme === "auto" ? "dark" : setup.theme === "dark" ? "light" : "auto";
              syncSettings();
            },
          },
        ];
        if (state.route === "play") {
          list.push({
            icon: "🏁",
            label: _t("结束并看兑奖单"),
            desc: _t("查看当前已套中的奖品"),
            run: function () { finishGame(); },
          });
          list.push({
            icon: "🔄",
            label: _t("重新配置圈数/奖品"),
            desc: _t("返回第一步"),
            run: function () { setRoute("setup-rings"); },
          });
        }
        return list;
      },
      showHome: function () {
        return state.route !== "setup-rings" && !state.lootOpen && !state.editingPrizeId && !state.addingPrize;
      },
      layers: function () {
        var stack = [];
        if (state.route === "setup-prizes") stack.push(function () { setRoute("setup-rings"); });
        else if (state.route === "play") stack.push(function () { setRoute("setup-prizes"); });
        else if (state.route === "result") stack.push(function () { setRoute("setup-rings"); });

        if (state.lootOpen || state.editingPrizeId || state.addingPrize) {
          stack.push(function () {
            state.lootOpen = false;
            state.editingPrizeId = null;
            state.addingPrize = false;
            renderModal();
          });
        }
        return stack;
      },
    });
  }

  // 启动
  syncSettings();
  mountCapsule();
  render();

  // 便于调试与自动化测试读取状态
  root.RingTossApp = {
    getState: function () { return state; },
    getSetup: function () { return setup; },
    startGame: startGame,
    launchRing: launchRing,
    finishGame: finishGame,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
