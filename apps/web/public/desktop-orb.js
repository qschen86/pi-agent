// 以球心为原点、半径为 1。色带和高光共用合己品牌色。
function rtOrbRenderer(g, orb) {
  const style = getComputedStyle(orb);
  const token = (name) => style.getPropertyValue("--" + name).trim();
  const [violet, blue, cyan, teal, pink, magenta, shade] =
    ["violet", "blue", "cyan", "teal", "pink", "magenta", "shadow-tint"].map(k => token("heji-" + k));
  const white = token("highlight");
  const mix = (a, b, weight) => `color-mix(in srgb, ${a} ${weight}%, ${b})`;
  const tint = (c, weight) => mix(c, white, weight);
  const alpha = (c, weight) => mix(c, "transparent", weight);
  function stops(gradient, colors) {
    for (const [at, color] of colors) gradient.addColorStop(at, color);
    return gradient;
  }
  function solid(paint, opacity = 1) {
    g.globalAlpha = opacity;
    g.fillStyle = paint;
    g.fillRect(-1, -1, 2, 2);
  }
  function glow(x, y, width, height, angle, color, opacity) {
    g.save();
    g.translate(x, y);
    g.rotate(angle);
    g.scale(width, height);
    // Canvas 按非预乘通道插值，终点保留同一色相，避免渐隐到透明黑时出现暗圈。
    solid(stops(g.createRadialGradient(0, 0, 0, 0, 0, 1), [[0, color], [.48, alpha(color, 55)], [1, alpha(color, .01)]]), opacity);
    g.restore();
  }

  const ice = tint(teal, 22), rose = tint(pink, 38);
  const shell = stops(g.createLinearGradient(-.95, -.44, .88, .4), [
    [0, tint(magenta, 75)], [.32, tint(violet, 82)], [.62, tint(blue, 88)], [1, tint(cyan, 89)]
  ]);
  const rim = stops(g.createRadialGradient(0, 0, 0, 0, 0, 1), [
    [0, "transparent"], [.66, alpha(blue, 0)], [.88, alpha(shade, 15)], [.961, alpha(white, 38)], [1, alpha(blue, 72)]
  ]);
  const band = stops(g.createLinearGradient(-1, 0, 1, 0), [
    [0, rose], [.32, tint(pink, 27)], [.62, ice], [1, teal]
  ]);
  const radius = g.canvas.width / 2;
  g.setTransform(radius, 0, 0, radius, radius, radius);
  g.beginPath();
  g.arc(0, 0, 1, 0, Math.PI * 2);
  g.clip();

  // 沿同一条曲线叠出柔和的边缘，只在光带中央留一条清晰的亮线。
  function ribbon(drift, offset) {
    g.beginPath();
    g.moveTo(-1.12, .13 + offset * .37);
    g.bezierCurveTo(-.27, -.92 + drift + offset * 1.8, .11, 1.08 + drift + offset * .77, 1.13, -.37 + offset * .81);
  }
  // 手机玻璃镜片需要一张完整的静态纹理。
  function texture() {
    const time = 2.15;
    solid(shell);
    g.save();
    const sway = Math.sin(time * 1.17), sway2 = Math.cos(time * .83), sway3 = Math.sin(time * .61);
    glow(-.68 + .06 * sway, .16 + .05 * sway2, .78, .92, 0, magenta, .58 + .08 * sway3);
    glow(.53 + .05 * sway2, -.46 + .05 * sway, .8, .78, 0, tint(pink, 53), .72 - .08 * sway3);
    glow(-.26 + .04 * sway3, .59 + .05 * sway, .85, .64, -.2, violet, .68 + .08 * sway2);
    glow(.65 - .05 * sway, .35 + .04 * sway3, .65, .89, .58, teal, .86 - .08 * sway2);
    glow(.1 + .05 * sway2, -.58 + .04 * sway3, 1.12, .69, -.36, ice, .61 + .1 * sway);

    const drift = .16 * Math.sin(time * .86) + .06 * Math.sin(time * 1.63);
    g.save();
    g.rotate(-.22 + .06 * Math.sin(time) + .03 * sway2);
    g.globalCompositeOperation = "screen";
    g.strokeStyle = band;
    g.lineWidth = .043;
    for (let n = -28; n <= 28; n++) {
      const t = n / 28;
      ribbon(drift, t * .266);
      g.globalAlpha = .126 * (1 - t * t) ** 2;
      g.stroke();
    }
    ribbon(drift, 0);
    g.strokeStyle = white;
    for (const [width, opacity] of [[.15, .09], [.094, .15], [.052, .25], [.024, .29]]) {
      g.lineWidth = width;
      g.globalAlpha = opacity;
      g.stroke();
    }
    g.restore();
    glow(.02 + drift, .025, .58, .39, -.29, white, .49);
    glow(.31, .72, .74, .28, -.48, ice, .78);
    glow(-.48, .61, .48, .19, .65, rose, .6);
    g.restore();
  }
  return (pressure, x, y, withTexture = false) => {
    g.clearRect(-1, -1, 2, 2);
    if (withTexture) texture();
    solid(rim);
    if (pressure > 0) glow(0, 0, .58, .39, -.29, white, .15 * pressure);
    glow(-.32 + x * .05, -.63 + y * .04, .68, .29, -.39, white, .8);
    glow(-.4 + x * .04, -.69, .32, .067, -.46, white, .98);
    glow(.81, -.23, .078, .33, .3, white, .49);
    glow(.3, .84, .47, .076, -.32, ice, .79);
  };
}

// 手机悬浮入口与 PC 左上角固顶入口共用同一套 .rt-orb 球面。
function rtCreateFloatingOrb() {
  const orb = document.createElement("span");
  orb.className = "rt-orb";
  orb.setAttribute("aria-hidden", "true");
  const glow = document.createElement("i");
  glow.className = "rt-orb-glow";
  const core = document.createElement("span");
  core.className = "rt-orb-core";
  for (const name of ["b1", "b2", "b3"]) {
    const layer = document.createElement("i");
    layer.className = "rt-orb-blob " + name;
    core.append(layer);
  }
  orb.append(glow, core);
  return orb;
}

// 手机端保持原有链接和手势。进入可视区域再加载用于展开和收回的 GlassButton。
(() => {
  if (!window.customElements || customElements.get("rt-new-aurora")) return;
  const reduce = matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
  // 品牌原色在浅色和夜间一致。列表重绘复用首帧，镜片可用时才编码一次纹理。
  let surface, texture;
  // 只在手机列表的球已经可见后准备新会话代码。与按下、路由共用一次加载，
  // 不构建表单、不读配置，也不提前聚焦。切走、隐藏或省流量时仍按需打开。
  function prepareComposer(ball) {
    const loader = window.piRouteModules;
    if (!loader?.has("rt-new") || loader.state("rt-new") !== "idle") return;
    const prepare = () => {
      if (!ball.isConnected || !ball.closest(".rt-new-btn") || ball.closest("[inert]") ||
          location.hash !== "#/rt" || document.hidden || navigator.connection?.saveData ||
          loader.state("rt-new") !== "idle") return;
      void loader.ensure("rt-new").catch(() => {}); // 下次实际按下时可重试。
    };
    if (window.requestIdleCallback) window.requestIdleCallback(prepare);
    else setTimeout(prepare, 200);
  }

  customElements.define("rt-new-aurora", class extends HTMLElement {
    connectedCallback() {
      if (this.closest("[inert]") || !this.isConnected || this.controller) return;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 144;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      try {
        if (!surface) {
          const frame = canvas.cloneNode();
          rtOrbRenderer(frame.getContext("2d"), this)(0, 0, 0, true);
          surface = frame;
        }
        ctx.drawImage(surface, 0, 0);
      } catch { return; }
      const controller = this.controller = new AbortController();
      const { signal } = controller;
      canvas.addEventListener("contextlost", () => this.disposeLens(), { signal });
      this.append(canvas, rtCreateFloatingOrb());
      this.classList.add("rt-orb-aurora");
      if (!window.IntersectionObserver || navigator.connection?.saveData) return;
      const layer = document.createElement("span");
      layer.className = "heji-glass";
      const sync = async () => {
        if (reduce.matches) {
          this.unmount?.();
          this.unmount = null;
          this.createMorph = null;
          layer.remove();
          return;
        }
        try {
          const { mountLens, createMorph } = await import("/mobile-lens.generated.js?v=33c14379b715");
          // 首次快速点击时模块可能在形变途中才下载完，不给已隐藏的列表按钮初始化 WebGL。
          if (signal.aborted || reduce.matches || this.unmount || this.closest(".rt-orb-background")) return;
          texture ??= 'url("' + surface.toDataURL() + '")';
          layer.style.setProperty("--orb-surface", texture);
          this.append(layer);
          this.unmount = mountLens(layer);
          this.createMorph = createMorph;
        } catch { layer.remove(); }
      };
      this.observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting || signal.aborted) return;
        this.observer.disconnect();
        prepareComposer(this);
        if (!window.WebGL2RenderingContext) return;
        reduce.addEventListener("change", sync, { signal });
        void sync();
      });
      this.observer.observe(this);
    }
    disconnectedCallback() {
      // 同一次渲染中，原镜片会在列表按钮和输入框之间移动。
      queueMicrotask(() => { if (!this.isConnected) this.disposeLens(); });
    }
    disposeLens() {
      this.createMorph = null;
      this.controller?.abort();
      this.controller = null;
      this.observer?.disconnect();
      this.unmount?.();
      this.unmount = null;
      this.replaceChildren();
      this.classList.remove("rt-orb-aurora");
    }
  });
})();
