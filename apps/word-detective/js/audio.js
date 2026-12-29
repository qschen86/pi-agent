/*
 * 句子侦探社 —— 程序化音效（Web Audio，无音频文件）
 * ------------------------------------------------------------------
 * 全部用振荡器现场合成：点一下、找到线索、答对、答错、盖章、拿星星。
 * 浏览器要求先有用户手势才能出声，所以第一次点击时 unlock()。
 * 静音偏好存在 localStorage，和进度分开存（换小朋友也不用重设）。
 */
(function (root) {
  "use strict";

  const KEY = "wd.sfx";

  let ctx = null;
  let master = null;
  let enabled = true;
  try {
    enabled = root.localStorage ? root.localStorage.getItem(KEY) !== "off" : true;
  } catch (err) {
    enabled = true;
  }

  function ensure() {
    if (ctx) return ctx;
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
    } catch (err) {
      return null;
    }
    master = ctx.createGain();
    master.gain.value = enabled ? 0.32 : 0;
    master.connect(ctx.destination);
    return ctx;
  }

  function unlock() {
    const c = ensure();
    if (c && c.state === "suspended") c.resume().catch(function () {});
  }

  function setEnabled(value) {
    enabled = !!value;
    try {
      root.localStorage && root.localStorage.setItem(KEY, enabled ? "on" : "off");
    } catch (err) {
      /* 存不了就算了，本次会话里仍然生效 */
    }
    if (master) master.gain.value = enabled ? 0.32 : 0;
    if (enabled) unlock();
  }

  function isEnabled() {
    return enabled;
  }

  function tone(opts) {
    const c = ensure();
    if (!c || !enabled) return;
    const at = c.currentTime + (opts.delay || 0);
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = opts.type || "sine";
    osc.frequency.setValueAtTime(opts.from, at);
    if (opts.to && opts.to !== opts.from) osc.frequency.exponentialRampToValueAtTime(opts.to, at + opts.dur);
    const peak = opts.peak == null ? 0.6 : opts.peak;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + opts.dur);
    osc.connect(gain);
    gain.connect(master);
    osc.start(at);
    osc.stop(at + opts.dur + 0.02);
  }

  function noise(dur, peak) {
    const c = ensure();
    if (!c || !enabled) return;
    const frames = Math.floor(c.sampleRate * dur);
    const buffer = c.createBuffer(1, frames, c.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / frames, 2.4);
    const src = c.createBufferSource();
    src.buffer = buffer;
    const gain = c.createGain();
    gain.gain.value = peak == null ? 0.25 : peak;
    const filter = c.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 1600;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start();
  }

  root.WDAudio = {
    unlock: unlock,
    setEnabled: setEnabled,
    isEnabled: isEnabled,
    /** 点词块 */
    tap: function () {
      tone({ from: 620, to: 760, dur: 0.07, type: "triangle", peak: 0.34 });
    },
    /** 点错 / 陷阱 */
    nope: function () {
      tone({ from: 300, to: 190, dur: 0.22, type: "sawtooth", peak: 0.24 });
    },
    /** 找到一个角色 */
    found: function (step) {
      const base = 520 + (step || 0) * 90;
      tone({ from: base, to: base * 1.5, dur: 0.12, type: "triangle", peak: 0.4 });
    },
    /** 答对整题 */
    correct: function () {
      [660, 880, 1100].forEach(function (freq, i) {
        tone({ from: freq, to: freq, dur: 0.16, type: "sine", delay: i * 0.085, peak: 0.45 });
      });
      noise(0.12, 0.08);
    },
    /** 排错顺序 */
    retry: function () {
      tone({ from: 420, to: 380, dur: 0.16, type: "triangle", peak: 0.3 });
      tone({ from: 340, to: 300, dur: 0.18, type: "triangle", delay: 0.1, peak: 0.24 });
    },
    /** 盖章：句号 → 问号 */
    stamp: function () {
      tone({ from: 180, to: 90, dur: 0.16, type: "square", peak: 0.3 });
      noise(0.2, 0.22);
    },
    /** 拿到星星 */
    star: function () {
      [880, 1174, 1568].forEach(function (freq, i) {
        tone({ from: freq, to: freq, dur: 0.18, type: "sine", delay: i * 0.07, peak: 0.28 });
      });
    },
    /** 通关 */
    fanfare: function () {
      [523, 659, 784, 1046].forEach(function (freq, i) {
        tone({ from: freq, to: freq, dur: 0.26, type: "triangle", delay: i * 0.12, peak: 0.42 });
      });
    },
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
