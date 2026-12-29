/*
 * 心愿挑战岛 —— 画面特效
 * canvas 彩带 / 星星 + DOM 漂浮文字（+10 ⭐ 飞进积分条）。
 * 没有粒子时不跑 rAF，手机上不浪费电。
 */
(function (root) {
  "use strict";

  var canvas = null;
  var ctx = null;
  var floats = null;
  var particles = [];
  var raf = null;
  var dpr = 1;

  var COLORS = ["#ffcf3d", "#ff7a7a", "#6ec6ff", "#4ecfa0", "#a98bff", "#ff9f43", "#ff8fb1"];

  function size() {
    if (!canvas) return;
    dpr = Math.min(2, root.devicePixelRatio || 1);
    canvas.width = Math.floor(root.innerWidth * dpr);
    canvas.height = Math.floor(root.innerHeight * dpr);
    canvas.style.width = root.innerWidth + "px";
    canvas.style.height = root.innerHeight + "px";
  }

  function init(canvasEl, floatLayer) {
    canvas = canvasEl;
    floats = floatLayer;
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
    var alive = [];
    particles.forEach(function (p) {
      p.vy += p.gravity;
      p.vx *= 0.995;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.spin;
      p.life -= 1;
      if (p.life > 0 && p.y < root.innerHeight + 60) {
        alive.push(p);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = Math.max(0, Math.min(1, p.life / 22));
        ctx.fillStyle = p.color;
        if (p.star) {
          drawStar(ctx, p.size);
        } else if (p.round) {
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
  }

  function drawStar(context, size) {
    var outer = size / 2;
    var inner = outer * 0.45;
    context.beginPath();
    for (var i = 0; i < 10; i += 1) {
      var radius = i % 2 === 0 ? outer : inner;
      var angle = (Math.PI / 5) * i - Math.PI / 2;
      var x = Math.cos(angle) * radius;
      var y = Math.sin(angle) * radius;
      if (i === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.closePath();
    context.fill();
  }

  function ensureLoop() {
    if (!raf) raf = root.requestAnimationFrame(tick);
  }

  function confetti(options) {
    options = options || {};
    var count = options.count || 60;
    var origin = options.origin || { x: root.innerWidth / 2, y: root.innerHeight * 0.3 };
    var spread = options.spread === undefined ? 1 : options.spread;
    var colors = options.colors || COLORS;
    for (var i = 0; i < count; i += 1) {
      var angle = Math.random() * Math.PI * 2;
      var speed = (2.4 + Math.random() * 5.2) * spread;
      particles.push({
        x: origin.x,
        y: origin.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - (options.lift === undefined ? 3 : options.lift),
        gravity: 0.16,
        size: 7 + Math.random() * 8,
        color: colors[i % colors.length],
        rot: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 0.35,
        life: 70 + Math.random() * 40,
        round: Math.random() < 0.22,
        star: Math.random() < 0.18
      });
    }
    ensureLoop();
  }

  function rain(options) {
    options = options || {};
    var count = options.count || 50;
    for (var i = 0; i < count; i += 1) {
      particles.push({
        x: Math.random() * root.innerWidth,
        y: -40 - Math.random() * root.innerHeight * 0.5,
        vx: (Math.random() - 0.5) * 1.2,
        vy: 2 + Math.random() * 2.4,
        gravity: 0.02,
        size: 8 + Math.random() * 8,
        color: COLORS[i % COLORS.length],
        rot: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 0.3,
        life: 240,
        round: Math.random() < 0.3,
        star: Math.random() < 0.25
      });
    }
    ensureLoop();
  }

  function burst(x, y, color) {
    for (var i = 0; i < 16; i += 1) {
      var angle = (Math.PI * 2 * i) / 16;
      var speed = 2.5 + Math.random() * 2.5;
      particles.push({
        x: x,
        y: y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        gravity: 0.04,
        size: 9 + Math.random() * 4,
        color: color || COLORS[i % COLORS.length],
        rot: 0,
        spin: 0.12,
        life: 34,
        star: i % 2 === 0,
        round: true
      });
    }
    ensureLoop();
  }

  function rectOf(el) {
    var r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    return r && r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  }

  /** 把一句话（例如 +10 ⭐）从起点飞到终点，落点会轻轻弹一下。 */
  function flyText(text, from, to, options) {
    options = options || {};
    if (!floats || !from || !to) return;
    var span = document.createElement("span");
    span.className = "fly-text" + (options.className ? " " + options.className : "");
    span.textContent = text;
    span.style.left = from.x + "px";
    span.style.top = from.y + "px";
    floats.appendChild(span);
    var dx = to.x - from.x;
    var dy = to.y - from.y;
    var duration = options.duration || 760;
    var anim = span.animate([
      { transform: "translate(-50%, -50%) scale(0.4)", opacity: 0 },
      { transform: "translate(-50%, -50%) scale(1.25)", opacity: 1, offset: 0.18 },
      { transform: "translate(calc(-50% + " + dx * 0.55 + "px), calc(-50% + " + (dy * 0.55 - 40) + "px)) scale(1)", opacity: 1, offset: 0.65 },
      { transform: "translate(calc(-50% + " + dx + "px), calc(-50% + " + dy + "px)) scale(0.35)", opacity: 0.1 }
    ], { duration: duration, easing: "cubic-bezier(.22,.8,.3,1)" });
    anim.onfinish = function () {
      span.remove();
      if (to.element) {
        to.element.classList.remove("bump");
        void to.element.offsetWidth;
        to.element.classList.add("bump");
      }
    };
  }

  /** 立刻清掉正在飞的彩带 / 星星（扣分结算前用，不和刚才的庆祝混在一起）。 */
  function clear() {
    particles = [];
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, root.innerWidth, root.innerHeight);
    }
  }

  function shake(el) {
    if (!el) return;
    el.classList.remove("shake");
    void el.offsetWidth;
    el.classList.add("shake");
  }

  root.ChallengeFX = {
    init: init,
    confetti: confetti,
    rain: rain,
    burst: burst,
    flyText: flyText,
    rectOf: rectOf,
    clear: clear,
    shake: shake
  };
})(typeof window !== "undefined" ? window : globalThis);
