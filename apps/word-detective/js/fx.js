/*
 * 句子侦探社 —— 画面小特效
 * ------------------------------------------------------------------
 * 一个 canvas 画彩带 / 星光，一个 #floats 层放会飘起来的小字（+1 ⭐）。
 * 全部无依赖；canvas 尺寸跟着视口走，省电：没有粒子就不跑 rAF。
 */
(function (root) {
  "use strict";

  let canvas = null;
  let ctx = null;
  let floats = null;
  let particles = [];
  let raf = null;
  let dpr = 1;

  const COLORS = ["#e0523a", "#f3b13a", "#3e7cb1", "#2a9d8f", "#8e5cc4", "#ff8fb1"];

  function size() {
    if (!canvas) return;
    dpr = Math.min(2, root.devicePixelRatio || 1);
    canvas.width = Math.floor(root.innerWidth * dpr);
    canvas.height = Math.floor(root.innerHeight * dpr);
    canvas.style.width = root.innerWidth + "px";
    canvas.style.height = root.innerHeight + "px";
  }

  function init(canvasEl, floatEl) {
    canvas = canvasEl;
    floats = floatEl;
    if (!canvas) return;
    ctx = canvas.getContext("2d");
    size();
    root.addEventListener("resize", size);
  }

  function tick() {
    raf = null;
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, root.innerWidth, root.innerHeight);
    const alive = [];
    particles.forEach(function (p) {
      p.vy += p.gravity;
      p.vx *= 0.995;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.spin;
      p.life -= 1;
      if (p.life > 0 && p.y < root.innerHeight + 40) {
        alive.push(p);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = Math.max(0, Math.min(1, p.life / 24));
        ctx.fillStyle = p.color;
        if (p.round) {
          ctx.beginPath();
          ctx.arc(0, 0, p.size / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        }
        ctx.restore();
      }
    });
    particles = alive;
    if (particles.length) raf = root.requestAnimationFrame(tick);
    else if (ctx) ctx.clearRect(0, 0, root.innerWidth, root.innerHeight);
  }

  function confetti(opts) {
    const options = opts || {};
    const count = options.count || 46;
    const x = options.x == null ? root.innerWidth / 2 : options.x;
    const y = options.y == null ? root.innerHeight * 0.34 : options.y;
    const spread = options.spread || 1;
    for (let i = 0; i < count; i++) {
      const angle = (Math.random() * Math.PI - Math.PI / 2) * spread;
      const speed = 3 + Math.random() * 7;
      particles.push({
        x: x + (Math.random() - 0.5) * 60,
        y: y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 3,
        gravity: 0.16 + Math.random() * 0.1,
        size: 6 + Math.random() * 8,
        rot: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 0.34,
        life: 60 + Math.random() * 40,
        color: COLORS[Math.floor(Math.random() * COLORS.length)],
        round: Math.random() < 0.4,
      });
    }
    if (!raf) raf = root.requestAnimationFrame(tick);
  }

  /** 飘一行小字（奖励、提示） */
  function pop(text, opts) {
    if (!floats) return;
    const options = opts || {};
    const el = root.document.createElement("div");
    el.className = "float " + (options.tone ? "float--" + options.tone : "");
    el.textContent = text;
    el.style.left = (options.x == null ? 50 : options.x) + "%";
    el.style.top = (options.y == null ? 46 : options.y) + "%";
    floats.appendChild(el);
    root.setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 1100);
  }

  function burst(el, text) {
    let x = 50;
    let y = 46;
    if (el && el.getBoundingClientRect) {
      const r = el.getBoundingClientRect();
      x = ((r.left + r.width / 2) / root.innerWidth) * 100;
      y = ((r.top + r.height / 2) / root.innerHeight) * 100;
    }
    pop(text, { x: x, y: y, tone: "good" });
    confetti({ x: (x / 100) * root.innerWidth, y: (y / 100) * root.innerHeight, count: 18 });
  }

  root.WDFX = {
    init: init,
    confetti: confetti,
    pop: pop,
    burst: burst,
    reset: function () {
      particles = [];
      if (ctx) ctx.clearRect(0, 0, root.innerWidth, root.innerHeight);
    },
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
