/*
 * 心愿挑战岛 —— 音效
 * 全部用 WebAudio 现场合成，不下载任何音频文件（离线也能响）。
 * 第一次用户点击后才创建 AudioContext，符合浏览器的自动播放限制。
 */
(function (root) {
  "use strict";

  var ctx = null;
  var muted = false;

  function context() {
    if (muted) return null;
    if (ctx) return ctx;
    var Ctor = root.AudioContext || root.webkitAudioContext;
    if (!Ctor) return null;
    try { ctx = new Ctor(); } catch (_) { return null; }
    return ctx;
  }

  function unlock() {
    var c = context();
    if (c && c.state === "suspended") c.resume().catch(function () {});
  }

  function tone(opts) {
    var c = context();
    if (!c) return;
    var start = c.currentTime + (opts.delay || 0);
    var osc = c.createOscillator();
    var gain = c.createGain();
    osc.type = opts.type || "triangle";
    osc.frequency.setValueAtTime(opts.from, start);
    if (opts.to && opts.to !== opts.from) osc.frequency.exponentialRampToValueAtTime(opts.to, start + opts.duration);
    var peak = (opts.volume === undefined ? 0.18 : opts.volume);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + opts.duration);
    osc.connect(gain).connect(c.destination);
    osc.start(start);
    osc.stop(start + opts.duration + 0.03);
  }

  var Audio = {
    setMuted: function (value) { muted = !!value; },
    unlock: unlock,
    tap: function () {
      unlock();
      tone({ from: 680, to: 620, duration: 0.07, volume: 0.1, type: "triangle" });
    },
    success: function () {
      unlock();
      [523.25, 659.25, 783.99, 1046.5].forEach(function (freq, index) {
        tone({ from: freq, to: freq, duration: 0.22, delay: index * 0.09, volume: 0.16, type: "triangle" });
      });
    },
    fanfare: function () {
      unlock();
      var notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5, 1318.5];
      notes.forEach(function (freq, index) {
        tone({ from: freq, to: freq, duration: 0.26, delay: index * 0.11, volume: 0.17, type: "square" });
      });
      tone({ from: 261.63, to: 261.63, duration: 0.9, delay: 0.1, volume: 0.08, type: "sine" });
      tone({ from: 392, to: 392, duration: 0.9, delay: 0.1, volume: 0.06, type: "sine" });
    },
    coin: function () {
      unlock();
      tone({ from: 988, to: 988, duration: 0.08, volume: 0.12, type: "square" });
      tone({ from: 1319, to: 1319, duration: 0.2, delay: 0.08, volume: 0.12, type: "square" });
    },
    open: function () {
      unlock();
      tone({ from: 300, to: 900, duration: 0.35, volume: 0.14, type: "sawtooth" });
      tone({ from: 600, to: 1400, duration: 0.4, delay: 0.2, volume: 0.1, type: "triangle" });
    },
    oops: function () {
      unlock();
      tone({ from: 300, to: 180, duration: 0.25, volume: 0.12, type: "sawtooth" });
    }
  };

  root.ChallengeAudio = Audio;
})(typeof window !== "undefined" ? window : globalThis);
