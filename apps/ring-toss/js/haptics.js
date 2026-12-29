/*
 * 物理触感（震动）引擎：双通道自动切换
 * - (a) 在 Native Android App 中运行时：优先走原生壳 haptics.play（Android VibrationEffect，
 *       支持精确时长与振幅控制，覆盖起手/投掷/撞奖品/落地弹跳/卡口/套中）。
 * - (b) 在普通 PWA / 手机浏览器中运行时：使用 Web Vibration API（navigator.vibrate），
 *       并根据物理撞击强度动态缩放震动时长与多段节奏；iOS 上在直接手势瞬间尝试轻量开关触觉。
 * - 同时向外发出 visualShake 回调，让画布同步产生细微冲击微震。
 */
(function (root) {
  "use strict";

  var enabled = true;
  var shakeListener = null;
  var iosSwitchLabel = null;

  function clamp01(v) {
    var n = Number(v);
    if (!Number.isFinite(n)) return 0.7;
    return Math.max(0, Math.min(1, n));
  }

  /**
   * 寻找同源宿主或当前窗口上的 piAndroidShell 原生桥。
   */
  function findNativeShell(win) {
    var target = win || root;
    try {
      if (target.piAndroidShell && target.piAndroidShell.available && typeof target.piAndroidShell.haptic === "function") {
        return target.piAndroidShell;
      }
    } catch (_) { /* ignore */ }
    try {
      if (target.parent && target.parent !== target && target.parent.piAndroidShell && target.parent.piAndroidShell.available && typeof target.parent.piAndroidShell.haptic === "function") {
        return target.parent.piAndroidShell;
      }
    } catch (_) { /* cross-origin iframe */ }
    return null;
  }

  /**
   * 判定当前应该走原生 App 震动还是 PWA 震动。
   */
  function detectChannel(win) {
    var target = win || root;
    var shell = findNativeShell(target);
    if (shell && (typeof shell.canHaptic !== "function" || shell.canHaptic())) {
      return "native";
    }
    var nav = target.navigator;
    if (nav && typeof nav.vibrate === "function") {
      return "pwa";
    }
    return "visual";
  }

  /**
   * 为 PWA / Web Vibration API 生成按力度缩放的毫秒波形。
   */
  function pwaPattern(kind, intensity) {
    var k = clamp01(intensity);
    switch (kind) {
      case "tick":
        return [Math.round(6 + 5 * k)];
      case "grab":
        return [Math.round(8 + 6 * k)];
      case "throw":
        return [Math.round(12 + 16 * k)];
      case "bounce":
        return [Math.round(8 + 11 * k)];
      case "hit":
        if (k >= 0.65) {
          return [Math.round(16 + 10 * k), 16, Math.round(10 + 6 * k)];
        }
        return [Math.round(12 + 12 * k)];
      case "settle":
        return [9, 22, 12];
      case "win":
        return [20, 38, 30, 32, 62];
      default:
        return [14];
    }
  }

  /**
   * iOS 17.4+ Safari 在直接用户手势瞬间可以通过 switch checkbox label 触发极轻 Taptic 反馈。
   */
  function ensureIosSwitch() {
    if (iosSwitchLabel || !root.document || !root.document.body) return iosSwitchLabel;
    try {
      var wrap = root.document.createElement("div");
      wrap.className = "sr-only";
      wrap.setAttribute("aria-hidden", "true");
      var input = root.document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("switch", "");
      input.id = "ring-toss-ios-haptic";
      var label = root.document.createElement("label");
      label.setAttribute("for", input.id);
      wrap.appendChild(input);
      wrap.appendChild(label);
      root.document.body.appendChild(wrap);
      iosSwitchLabel = label;
    } catch (_) {
      iosSwitchLabel = null;
    }
    return iosSwitchLabel;
  }

  function triggerVisualShake(kind, intensity) {
    if (typeof shakeListener !== "function") return;
    var k = clamp01(intensity);
    var amount = 0;
    if (kind === "hit") amount = 2.6 + 4.4 * k;
    else if (kind === "win") amount = 5.5;
    else if (kind === "bounce") amount = 0.8 + 1.8 * k;
    else if (kind === "throw") amount = 0.6 + 1.2 * k;
    if (amount > 0) shakeListener(amount, kind);
  }

  function triggerPwaVibrate(kind, intensity, fromGesture, win) {
    var target = win || root;
    var nav = target.navigator;
    if (nav && typeof nav.vibrate === "function") {
      try {
        var pattern = pwaPattern(kind, intensity);
        nav.vibrate(pattern);
        return { channel: "pwa", pattern: pattern, ok: true };
      } catch (_) { /* ignore */ }
    }
    if (fromGesture) {
      var label = ensureIosSwitch();
      if (label) {
        try { label.click(); return { channel: "ios-switch", ok: true }; } catch (_) { /* ignore */ }
      }
    }
    return { channel: "visual", ok: false };
  }

  /**
   * 触发一次物理触感。
   * - 原生 App 环境：直接调用原生 haptics.play（如旧 APK 不支持则自动回退 PWA 震动）。
   * - PWA 环境：直接调用 navigator.vibrate。
   */
  function play(kind, intensity, options) {
    var k = clamp01(intensity === undefined ? 0.75 : intensity);
    var opts = options || {};
    var win = opts.win || root;

    triggerVisualShake(kind, k);
    if (!enabled) return { channel: "muted", ok: false };

    var shell = findNativeShell(win);
    if (shell && (typeof shell.canHaptic !== "function" || shell.canHaptic())) {
      var payload = { kind: kind, intensity: Math.round(k * 100) / 100 };
      try {
        var res = shell.haptic(payload);
        if (res && typeof res.then === "function") {
          res.then(function (r) {
            if (r && r.supported === false) {
              triggerPwaVibrate(kind, k, !!opts.fromGesture, win);
            }
          }).catch(function () {
            triggerPwaVibrate(kind, k, !!opts.fromGesture, win);
          });
        }
        return { channel: "native", payload: payload, ok: true };
      } catch (_) {
        return triggerPwaVibrate(kind, k, !!opts.fromGesture, win);
      }
    }

    return triggerPwaVibrate(kind, k, !!opts.fromGesture, win);
  }

  function setEnabled(on) { enabled = !!on; }
  function isEnabled() { return enabled; }
  function onShake(fn) { shakeListener = typeof fn === "function" ? fn : null; }

  root.RingTossHaptics = {
    play: play,
    detectChannel: detectChannel,
    pwaPattern: pwaPattern,
    setEnabled: setEnabled,
    isEnabled: isEnabled,
    onShake: onShake,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
