/*
 * 物理音效合成器（零外部音频资源，纯 Web Audio 实时合成）：
 * 配合震动触感强化通感体验——甩圈破风、撞击塑料/木质奖品清脆声、落地弹跳声、套中欢呼和弦。
 */
(function (root) {
  "use strict";

  var ctx = null;
  var enabled = true;

  function ensureContext() {
    if (!enabled) return null;
    var AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) {
      try { ctx = new AC(); } catch (_) { return null; }
    }
    if (ctx.state === "suspended") {
      try { ctx.resume(); } catch (_) { /* ignore */ }
    }
    return ctx;
  }

  function unlock() {
    ensureContext();
  }

  function clamp01(v) {
    var n = Number(v);
    if (!Number.isFinite(n)) return 0.6;
    return Math.max(0.05, Math.min(1, n));
  }

  function playWhoosh(intensity) {
    var c = ensureContext();
    if (!c) return;
    var k = clamp01(intensity);
    var now = c.currentTime;
    var dur = 0.14 + 0.08 * k;

    // 过滤白噪声做塑料圈甩出风声
    var len = Math.floor(c.sampleRate * dur);
    var buf = c.createBuffer(1, len, c.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);

    var src = c.createBufferSource();
    src.buffer = buf;

    var filter = c.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(420 + 260 * k, now);
    filter.frequency.exponentialRampToValueAtTime(1100 + 600 * k, now + dur);
    filter.Q.value = 1.6;

    var gain = c.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14 * k, now + dur * 0.35);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(c.destination);
    src.start(now);
  }

  function playClack(intensity) {
    var c = ensureContext();
    if (!c) return;
    var k = clamp01(intensity);
    var now = c.currentTime;

    // 塑料圈磕到奖品的清脆高频敲击 + 短共鸣
    var osc = c.createOscillator();
    var osc2 = c.createOscillator();
    var gain = c.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(680 + 360 * k, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.065);

    osc2.type = "sine";
    osc2.frequency.setValueAtTime(1420 + 480 * k, now);
    osc2.frequency.exponentialRampToValueAtTime(540, now + 0.045);

    gain.gain.setValueAtTime(0.24 * k, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);

    osc.connect(gain);
    osc2.connect(gain);
    gain.connect(c.destination);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + 0.08);
    osc2.stop(now + 0.08);
  }

  function playBounce(intensity) {
    var c = ensureContext();
    if (!c) return;
    var k = clamp01(intensity);
    var now = c.currentTime;

    var osc = c.createOscillator();
    var gain = c.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(280 + 180 * k, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.06);

    gain.gain.setValueAtTime(0.16 * k, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);

    osc.connect(gain);
    gain.connect(c.destination);
    osc.start(now);
    osc.stop(now + 0.075);
  }

  function playSettle() {
    var c = ensureContext();
    if (!c) return;
    var now = c.currentTime;
    var freqs = [520, 660];
    freqs.forEach(function (f, i) {
      var osc = c.createOscillator();
      var gain = c.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(f, now + i * 0.045);
      gain.gain.setValueAtTime(0.1, now + i * 0.045);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.045 + 0.08);
      osc.connect(gain);
      gain.connect(c.destination);
      osc.start(now + i * 0.045);
      osc.stop(now + i * 0.045 + 0.09);
    });
  }

  function playWin() {
    var c = ensureContext();
    if (!c) return;
    var now = c.currentTime;
    // 明快的三连上升大三和弦 + 八度收尾
    var notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach(function (freq, idx) {
      var t = now + idx * 0.075;
      var osc = c.createOscillator();
      var gain = c.createGain();
      osc.type = idx === 3 ? "triangle" : "sine";
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(idx === 3 ? 0.22 : 0.16, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, t + (idx === 3 ? 0.36 : 0.18));
      osc.connect(gain);
      gain.connect(c.destination);
      osc.start(t);
      osc.stop(t + 0.4);
    });
  }

  function playTick() {
    var c = ensureContext();
    if (!c) return;
    var now = c.currentTime;
    var osc = c.createOscillator();
    var gain = c.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(620, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.025);
    gain.gain.setValueAtTime(0.07, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
    osc.connect(gain);
    gain.connect(c.destination);
    osc.start(now);
    osc.stop(now + 0.035);
  }

  function setEnabled(on) { enabled = !!on; }
  function isEnabled() { return enabled; }

  root.RingTossAudio = {
    unlock: unlock,
    playWhoosh: playWhoosh,
    playClack: playClack,
    playBounce: playBounce,
    playSettle: playSettle,
    playWin: playWin,
    playTick: playTick,
    setEnabled: setEnabled,
    isEnabled: isEnabled,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
