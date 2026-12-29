// 单上下文 WebGL2 纯净液态玻璃光学引擎（方案 C：Apple 原生纯净水滴，双轨增强 + CSS 降级）
// - 全局只创建 1 个离屏 WebGL2 上下文，静止时自动停帧，零空闲开销。
// - 为 [data-lg-stage] 内的 [data-lg-lens] 提供真实圆角 SDF 斯涅尔弯曲折射 + 克制微色散（0.075）+ 菲涅尔纯白亮边。
// - 为全站 .btn.glass / .rt-head-pill / .pi-menu.is-glass 等玻璃控件提供轻量化指针跟随光泽（--lg-gx / --lg-gy）。
// - 无 WebGL2 或系统开启减弱动态效果 / 降低透明度 / 高对比度时，自动优雅回退至主样式表 CSS 玻璃。
(() => {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const VERT_SRC = `#version 300 es
  in vec2 a_pos;
  out vec2 v_uv;
  void main() {
    v_uv = a_pos * 0.5 + 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }`;

  const FRAG_SRC = `#version 300 es
  precision highp float;
  in vec2 v_uv;
  out vec4 outColor;

  uniform sampler2D u_scene;
  uniform vec2 u_sceneSize;
  uniform vec2 u_origin;
  uniform vec4 u_rect;
  uniform float u_pad;
  uniform float u_radius;
  uniform float u_bevel;
  uniform float u_refract;
  uniform float u_dispersion;
  uniform float u_blur;
  uniform float u_sat;
  uniform float u_bright;
  uniform vec4 u_tint;
  uniform vec2 u_pointer;
  uniform float u_hover;
  uniform float u_isDark;

  float sdRoundedBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  vec2 sdGrad(vec2 p, vec2 b, float r) {
    float e = 0.85;
    float dx = sdRoundedBox(p + vec2(e, 0.0), b, r) - sdRoundedBox(p - vec2(e, 0.0), b, r);
    float dy = sdRoundedBox(p + vec2(0.0, e), b, r) - sdRoundedBox(p - vec2(0.0, e), b, r);
    vec2 g = vec2(dx, dy);
    float len = length(g);
    return len > 1e-4 ? g / len : vec2(0.0, -1.0);
  }

  vec3 sampleBlurred(vec2 pxPos, float blurPx) {
    vec2 uv = clamp((pxPos - u_origin) / u_sceneSize, vec2(0.001), vec2(0.999));
    uv.y = 1.0 - uv.y;
    if (blurPx <= 0.35) return texture(u_scene, uv).rgb;
    vec2 texel = blurPx / u_sceneSize;
    vec3 acc = texture(u_scene, uv).rgb * 0.24;
    const float PI = 3.14159265;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * (PI * 0.25);
      acc += texture(u_scene, clamp(uv + vec2(cos(a), sin(a)) * texel, vec2(0.001), vec2(0.999))).rgb * 0.065;
    }
    for (int i = 0; i < 4; i++) {
      float a = float(i) * (PI * 0.5) + 0.3927;
      acc += texture(u_scene, clamp(uv + vec2(cos(a), sin(a)) * texel * 0.52, vec2(0.001), vec2(0.999))).rgb * 0.06;
    }
    return acc;
  }

  vec3 adjustColor(vec3 c, float sat, float bright) {
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    return clamp(mix(vec3(luma), c, sat) * bright, 0.0, 1.0);
  }

  void main() {
    vec2 boxSize = u_rect.zw;
    vec2 fullSize = boxSize + vec2(u_pad * 2.0);
    vec2 localPx = vec2(v_uv.x, 1.0 - v_uv.y) * fullSize - fullSize * 0.5;
    vec2 halfB = boxSize * 0.5;
    float rad = min(u_radius, min(halfB.x, halfB.y));

    float dist = sdRoundedBox(localPx, halfB, rad);
    if (dist > 0.0) {
      float shadowDist = sdRoundedBox(localPx - vec2(0.0, 4.5), halfB, rad);
      float softShadow = exp(-max(shadowDist, 0.0) * 0.17) * mix(0.11, 0.36, u_isDark);
      float hairline = exp(-dist * 1.45) * mix(0.07, 0.14, u_isDark);
      float a = clamp(softShadow + hairline, 0.0, 0.44);
      vec3 shadowCol = mix(vec3(0.14, 0.17, 0.32), vec3(0.01, 0.02, 0.05), u_isDark);
      outColor = vec4(shadowCol * a, a);
      return;
    }

    float edgeAA = smoothstep(0.0, -1.1, dist);
    float inside = -dist;
    float bevelW = min(u_bevel, min(halfB.x, halfB.y));
    float t = clamp(inside / max(bevelW, 1.0), 0.0, 1.0);

    float edgeSlope = pow(1.0 - t, 2.15);
    vec2 normal2D = sdGrad(localPx, halfB, rad);
    vec2 centerMag = -localPx * 0.036;
    vec2 bendOffset = -normal2D * (edgeSlope * u_refract * (1.0 + u_hover * 0.18)) + centerMag;
    vec2 screenPx = u_rect.xy + halfB + localPx;

    float blurAmt = u_blur * mix(0.65, 1.0, t);
    float disp = u_dispersion * pow(1.0 - t, 2.8);
    float r = sampleBlurred(screenPx + bendOffset * (1.0 + disp), blurAmt).r;
    float g = sampleBlurred(screenPx + bendOffset, blurAmt).g;
    float b = sampleBlurred(screenPx + bendOffset * (1.0 - disp), blurAmt).b;
    vec3 col = mix(adjustColor(vec3(r, g, b), u_sat, u_bright), u_tint.rgb, u_tint.a);

    vec2 lightDir1 = normalize(vec2(-0.58, -0.81));
    vec2 lightDir2 = normalize(vec2(0.54, 0.84));
    float spec1 = pow(max(dot(normal2D, lightDir1), 0.0), 2.4);
    float spec2 = pow(max(dot(normal2D, lightDir2), 0.0), 2.8);

    float rimLine = smoothstep(2.0, 0.0, inside);
    float softInner = smoothstep(5.0, 1.0, inside) * (1.0 - rimLine * 0.45);
    col += vec3(1.0) * (rimLine * mix(0.92, 0.68, u_isDark) * (0.26 + spec1 * 0.78) + softInner * spec1 * mix(0.22, 0.16, u_isDark));
    col += vec3(0.90, 0.96, 1.0) * (rimLine * mix(0.55, 0.42, u_isDark) * (0.10 + spec2 * 0.62) + softInner * spec2 * mix(0.14, 0.12, u_isDark));

    float normY = (localPx.y + halfB.y) / max(boxSize.y, 1.0);
    float meniscus = smoothstep(0.44, 0.02, normY) * smoothstep(0.0, 0.12, normY) * mix(0.18, 0.10, u_isDark);
    col += vec3(1.0) * meniscus;

    vec2 ptrPx = (u_pointer - 0.5) * boxSize;
    float ptrDist = length((localPx - ptrPx) / vec2(max(boxSize.x * 0.58, 64.0), max(boxSize.y * 0.92, 44.0)));
    col += vec3(1.0) * exp(-ptrDist * ptrDist * 2.6) * (0.06 + u_hover * 0.16) * mix(1.0, 0.62, u_isDark);

    float crispBorder = smoothstep(1.1, 0.0, inside) * (1.0 - spec1 * 0.88) * mix(0.055, 0.0, u_isDark);
    col = mix(col, vec3(0.48, 0.52, 0.66), crispBorder);

    col = clamp(col, 0.0, 1.0);
    outColor = vec4(col * edgeAA, edgeAA);
  }`;

  const POINTER_GLASS_SEL = ".btn.glass, .rt-head-pill, .pi-menu.is-glass, [data-lg-stage=navigation] [data-lg-lens], .nav-more-floating, .rt-list-more-menu, .rt-deploy-more-menu, .rt-turn-options";
  const PAD = 16;

  function prefersFallback() {
    return (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      window.matchMedia("(prefers-reduced-transparency: reduce)").matches ||
      window.matchMedia("(prefers-contrast: more)").matches ||
      window.matchMedia("(forced-colors: active)").matches
    );
  }

  function isDarkTheme() {
    const dt = document.documentElement.getAttribute("data-theme");
    if (dt === "dark") return true;
    if (dt === "light") return false;
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  // 全站玻璃控件轻量化指针光泽（零空闲开销）
  document.addEventListener("pointermove", (e) => {
    if (prefersFallback() || !(e.target instanceof Element)) return;
    const el = e.target.closest(POINTER_GLASS_SEL);
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    el.style.setProperty("--lg-gx", `${(((e.clientX - r.left) / r.width) * 100).toFixed(1)}%`);
    el.style.setProperty("--lg-gy", `${(((e.clientY - r.top) / r.height) * 100).toFixed(1)}%`);
  }, { passive: true });

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : null;
  }

  function drawStageArtwork(ctx, w, h, tone, dark) {
    ctx.save();
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(0, 0, w, h, 16);
    else ctx.rect(0, 0, w, h);
    ctx.clip();

    if (tone === "hero") {
      ctx.fillStyle = dark ? "#0c101d" : "#ffffff";
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = dark ? "rgba(255,255,255,0.14)" : "rgba(19,20,31,0.10)";
      for (let gx = 18; gx < w; gx += 20) {
        for (let gy = 18; gy < h; gy += 20) {
          ctx.beginPath();
          ctx.arc(gx, gy, 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(-20, h * 0.78);
      ctx.bezierCurveTo(w * 0.28, h * 0.14, w * 0.62, h * 0.92, w + 20, h * 0.22);
      ctx.lineWidth = 30;
      ctx.lineCap = "round";
      const silk = ctx.createLinearGradient(0, 0, w, 0);
      silk.addColorStop(0, "#0a84ff");
      silk.addColorStop(0.52, "#38bdf8");
      silk.addColorStop(1, "#6c3bff");
      ctx.strokeStyle = silk;
      ctx.globalAlpha = dark ? 0.78 : 0.84;
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = dark ? "#f8faff" : "#11131f";
      ctx.font = "700 28px -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang SC', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Liquid Glass", w * 0.5, h * 0.5);
    } else {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, "#1d4ed8");
      grad.addColorStop(0.52, "#0284c7");
      grad.addColorStop(1, "#38bdf8");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      const wave1 = ctx.createRadialGradient(w * 0.24, h * 0.15, 6, w * 0.24, h * 0.15, w * 0.45);
      wave1.addColorStop(0, "rgba(255,255,255,0.42)");
      wave1.addColorStop(0.55, "rgba(186,230,253,0.16)");
      wave1.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = wave1;
      ctx.fillRect(0, 0, w, h);

      const wave2 = ctx.createRadialGradient(w * 0.80, h * 0.88, 6, w * 0.80, h * 0.88, w * 0.48);
      wave2.addColorStop(0, "rgba(125,211,252,0.52)");
      wave2.addColorStop(0.55, "rgba(167,139,250,0.20)");
      wave2.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = wave2;
      ctx.fillRect(0, 0, w, h);

      ctx.beginPath();
      ctx.moveTo(-10, h * 0.72);
      ctx.bezierCurveTo(w * 0.34, h * 0.18, w * 0.66, h * 0.84, w + 10, h * 0.26);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "rgba(255,255,255,0.34)";
      ctx.stroke();
    }
    ctx.restore();
  }

  let glCanvas = null;
  let gl = null;
  let prog = null;
  let tex = null;
  let U = null;
  let supported = false;

  let overlay = null;
  let failed = false;

  function invalidate() {
    failed = true;
    supported = false;
    document.documentElement.classList.remove("pi-lg-ready");
    overlay?.lost();
  }

  function ensureWebGL() {
    if (failed || prefersFallback()) return false;
    if (prog) return supported;
    failed = true; // 初始化失败后不在每帧重复申请上下文。
    try {
      glCanvas = document.createElement("canvas");
      gl = glCanvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
      if (!gl) return false;
      glCanvas.addEventListener("webglcontextlost", invalidate);
      const vs = compile(gl, gl.VERTEX_SHADER, VERT_SRC);
      const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
      if (!vs || !fs) return false;
      prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { prog = null; return false; }
      gl.useProgram(prog);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const aPos = gl.getAttribLocation(prog, "a_pos");
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      U = {};
      ["u_scene", "u_origin", "u_sceneSize", "u_rect", "u_pad", "u_radius", "u_bevel", "u_refract", "u_dispersion",
        "u_blur", "u_sat", "u_bright", "u_tint", "u_pointer", "u_hover", "u_isDark"].forEach((name) => {
        U[name] = gl.getUniformLocation(prog, name);
      });
      failed = false;
      supported = true;
      document.documentElement.classList.add("pi-lg-ready");
      return true;
    } catch {
      return false;
    }
  }

  function presetOf(role, dark) {
    if (role === "primary") {
      return {
        bevel: 15, refract: 20, dispersion: 0.055, blur: 1.4, sat: 1.38, bright: dark ? 1.12 : 1.06,
        tint: dark ? [0.06, 0.52, 1.0, 0.66] : [0.04, 0.50, 1.0, 0.68]
      };
    }
    if (role === "lens") {
      return {
        bevel: 18, refract: 26, dispersion: 0.095, blur: 0.4, sat: 1.42, bright: dark ? 1.12 : 1.06,
        tint: dark ? [0.18, 0.26, 0.44, 0.09] : [1.0, 1.0, 1.0, 0.12]
      };
    }
    return {
      bevel: 15, refract: 22, dispersion: 0.075, blur: 1.0, sat: 1.38, bright: dark ? 1.12 : 1.06,
      tint: dark ? [0.12, 0.18, 0.34, 0.16] : [1.0, 1.0, 1.0, 0.20]
    };
  }

  const lensState = new WeakMap();
  const stageBound = new WeakSet();
  let rafId = 0;
  let burst = 0;

  function bindLens(el) {
    if (lensState.has(el)) return lensState.get(el);
    let c = el.querySelector(":scope > canvas.pi-lg-canvas");
    if (!c) {
      c = document.createElement("canvas");
      c.className = "pi-lg-canvas";
      c.setAttribute("aria-hidden", "true");
      el.insertBefore(c, el.firstChild);
    }
    const st = { el, canvas: c, ctx: c.getContext("2d"), px: 0.32, py: 0.22, hover: 0, targetHover: 0 };
    el.addEventListener("pointerenter", () => { st.targetHover = 0.7; schedule(8); });
    el.addEventListener("pointerleave", () => { st.targetHover = 0; schedule(8); });
    el.addEventListener("pointerdown", () => { st.targetHover = 1.0; schedule(8); });
    el.addEventListener("pointerup", () => { st.targetHover = 0.45; schedule(8); });
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) {
        st.px = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        st.py = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
        schedule(2);
      }
    }, { passive: true });
    lensState.set(el, st);
    return st;
  }

  function bindDragStage(stage) {
    if (stageBound.has(stage)) return;
    stageBound.add(stage);
    const droplet = stage.querySelector("[data-lg-draggable]");
    if (!droplet) return;
    let dragging = false;
    const move = (clientX, clientY) => {
      const sr = stage.getBoundingClientRect();
      const dr = droplet.getBoundingClientRect();
      const hw = dr.width * 0.5;
      const hh = dr.height * 0.5;
      const x = Math.max(hw + 8, Math.min(sr.width - hw - 8, clientX - sr.left));
      const y = Math.max(hh + 8, Math.min(sr.height - hh - 8, clientY - sr.top));
      droplet.style.left = `${x}px`;
      droplet.style.top = `${y}px`;
      schedule(4);
    };
    stage.addEventListener("pointerdown", (e) => {
      dragging = true;
      droplet.classList.add("is-dragging");
      try { stage.setPointerCapture(e.pointerId); } catch {}
      move(e.clientX, e.clientY);
    });
    stage.addEventListener("pointermove", (e) => { if (dragging) move(e.clientX, e.clientY); });
    const stop = () => { if (!dragging) return; dragging = false; droplet.classList.remove("is-dragging"); schedule(10); };
    stage.addEventListener("pointerup", stop);
    stage.addEventListener("pointercancel", stop);
  }

  function setLens(el, sr, r, st, dark, shared) {
    const cs = getComputedStyle(el);
    const parsedRad = parseFloat(cs.borderTopLeftRadius) || 999;
    const rad = Math.min(parsedRad, Math.min(r.width, r.height) * 0.5);
    const m = presetOf(el.dataset.lgRole || "pill", dark);
    gl.uniform4f(U.u_rect, r.left - sr.left, r.top - sr.top, r.width, r.height);
    gl.uniform1f(U.u_radius, rad);
    gl.uniform1f(U.u_bevel, m.bevel);
    gl.uniform1f(U.u_refract, m.refract);
    gl.uniform1f(U.u_dispersion, m.dispersion);
    gl.uniform1f(U.u_blur, shared ? 0.32 : m.blur);
    gl.uniform1f(U.u_sat, m.sat);
    gl.uniform1f(U.u_bright, m.bright);
    gl.uniform4f(U.u_tint, m.tint[0], m.tint[1], m.tint[2], shared ? (el.dataset.lgRole === "lens" ? 0.10 : dark ? 0.57 : 0.48) : m.tint[3]);
    gl.uniform2f(U.u_pointer, st.px, st.py);
    gl.uniform1f(U.u_hover, st.hover);
  }

  // 画布独占同一个上下文。所有透镜画到同一透明层，平移和缩放只更新采样坐标。
  function openOverlay(stage, lost) {
    if (overlay || !ensureWebGL()) return null;
    let previous, revision;
    glCanvas.className = "glass-overlay";
    glCanvas.setAttribute("aria-hidden", "true");
    stage.prepend(glCanvas);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    overlay = {
      lost,
      close() {
        if (overlay !== this) return;
        overlay = null;
        glCanvas.remove();
        previous = null;
        if (!failed) {
          gl.disable(gl.BLEND);
          glCanvas.width = glCanvas.height = 1;
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        }
        schedule();
      },
      paint({ source, version, x = 0, y = 0, width, height }) {
        if (overlay !== this || gl.isContextLost()) return false;
        const sr = stage.getBoundingClientRect();
        if (!sr.width || !sr.height) return true;
        const dark = isDarkTheme();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const sw = Math.round(sr.width * dpr), sh = Math.round(sr.height * dpr);
        if (Math.max(sw, sh, source.width, source.height) > limit) return false;
        if (glCanvas.width !== sw || glCanvas.height !== sh) {
          glCanvas.width = sw;
          glCanvas.height = sh;
        }
        if (previous !== source || revision !== version) {
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
          if (gl.getError() !== gl.NO_ERROR) return false;
          previous = source;
          revision = version;
        }
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(U.u_origin, x, y);
        gl.uniform2f(U.u_sceneSize, width || sr.width, height || sr.height);
        gl.uniform1f(U.u_pad, PAD);
        gl.uniform1f(U.u_isDark, dark ? 1 : 0);
        for (const el of stage.querySelectorAll("[data-lg-lens]")) {
          if (el.closest("[hidden], [data-glass-skip]")) continue;
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          gl.viewport(Math.round((r.left - sr.left - PAD) * dpr), Math.round((sr.bottom - r.bottom - PAD) * dpr),
            Math.round((r.width + PAD * 2) * dpr), Math.round((r.height + PAD * 2) * dpr));
          setLens(el, sr, r, { px: 0.32, py: 0.22, hover: el.matches(":active") ? 1 : 0 }, dark, true);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
        return true;
      }
    };
    return overlay;
  }

  // 会话导航只折射与原型相同的主题光带。纹理留在屏外，避免在标题和消息上铺画布。
  let navTexture, navKey;
  function navigationTexture(stage, width, height, dark) {
    const key = [width, height, dark].join("/");
    if (key === navKey) return navTexture;
    navTexture ??= document.createElement("canvas");
    navTexture.width = width;
    navTexture.height = height;
    const ctx = navTexture.getContext("2d");
    if (!ctx) return null;
    const styles = getComputedStyle(stage);
    const token = name => styles.getPropertyValue(name).trim();
    ctx.fillStyle = token("--surface");
    ctx.fillRect(0, 0, width, height);
    const wash = ctx.createLinearGradient(0, 0, width, height);
    wash.addColorStop(0, token("--ai-warm"));
    wash.addColorStop(.55, token("--accent"));
    wash.addColorStop(1, token("--ai-cool"));
    ctx.fillStyle = wash;
    ctx.globalAlpha = .17;
    ctx.fillRect(0, 0, width, height);
    const rim = ctx.createLinearGradient(0, 0, 0, height);
    rim.addColorStop(0, token("--highlight"));
    rim.addColorStop(.43, "transparent");
    rim.addColorStop(.87, token("--accent"));
    rim.addColorStop(1, token("--highlight"));
    ctx.fillStyle = rim;
    ctx.globalAlpha = .2;
    ctx.fillRect(0, 0, width, height);
    navKey = key;
    return navTexture;
  }

  function renderStages() {
    rafId = 0;
    if (overlay) return;
    const stages = [...document.querySelectorAll("[data-lg-stage]")].filter((s) => !s.closest("[hidden]"));
    if (!stages.length) return;
    const dark = isDarkTheme();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const useGL = ensureWebGL();
    let keepGoing = false;

    for (const stage of stages) {
      bindDragStage(stage);
      const sr = stage.getBoundingClientRect();
      if (sr.width < 8 || sr.height < 8) continue;

      const nav = stage.dataset.lgStage === "navigation";
      const sw = Math.max(1, Math.round(sr.width * dpr));
      const sh = Math.max(1, Math.round(sr.height * dpr));
      let stageCanvas;
      if (nav) {
        if (!useGL) continue;
        stageCanvas = navigationTexture(stage, sw, sh, dark);
        if (!stageCanvas) continue;
      } else {
        stageCanvas = stage.querySelector(":scope > canvas.pi-lg-stage-canvas");
        if (!stageCanvas) {
          stageCanvas = document.createElement("canvas");
          stageCanvas.className = "pi-lg-stage-canvas";
          stageCanvas.setAttribute("aria-hidden", "true");
          stage.insertBefore(stageCanvas, stage.firstChild);
        }
        if (stageCanvas.width !== sw || stageCanvas.height !== sh) {
          stageCanvas.width = sw;
          stageCanvas.height = sh;
        }
        const sctx = stageCanvas.getContext("2d");
        sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawStageArtwork(sctx, sr.width, sr.height, stage.dataset.lgStage || "silk", dark);
      }
      if (!useGL) continue;

      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, stageCanvas);
      gl.uniform1i(U.u_scene, 0);
      gl.uniform2f(U.u_origin, 0, 0);
      gl.uniform2f(U.u_sceneSize, sr.width, sr.height);
      gl.uniform1f(U.u_pad, PAD);
      gl.uniform1f(U.u_isDark, dark ? 1.0 : 0.0);

      for (const el of stage.querySelectorAll("[data-lg-lens]")) {
        if (el.closest("[hidden]")) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        const st = bindLens(el);
        if (!st.ctx) continue;
        const diff = st.targetHover - st.hover;
        if (Math.abs(diff) > 0.01) { st.hover += diff * 0.22; keepGoing = true; }
        else st.hover = st.targetHover;

        const fw = Math.ceil(r.width + PAD * 2);
        const fh = Math.ceil(r.height + PAD * 2);
        const pw = Math.max(1, Math.round(fw * dpr));
        const ph = Math.max(1, Math.round(fh * dpr));
        if (glCanvas.width !== pw || glCanvas.height !== ph) { glCanvas.width = pw; glCanvas.height = ph; }
        gl.viewport(0, 0, pw, ph);

        setLens(el, sr, r, st, dark, nav);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        // 顶栏外阴影由 CSS 绘制，去掉着色器的阴影留白，避免画布撑宽导航或裁切子菜单。
        const pad = nav ? Math.round(PAD * dpr) : 0;
        const width = pw - 2 * pad, height = ph - 2 * pad;
        if (st.canvas.width !== width || st.canvas.height !== height) { st.canvas.width = width; st.canvas.height = height; }
        st.ctx.clearRect(0, 0, width, height);
        st.ctx.drawImage(glCanvas, -pad, -pad);
      }
    }

    if (keepGoing || burst > 0) {
      if (burst > 0) burst--;
      rafId = requestAnimationFrame(renderStages);
    }
  }

  function schedule(frames = 2) {
    burst = Math.max(burst, frames);
    if (!rafId) rafId = requestAnimationFrame(renderStages);
  }

  if (typeof MutationObserver === "function") {
    new MutationObserver((records) => {
      if (records.some((r) => r.type === "attributes" || [...r.addedNodes].some((n) => n.nodeType === 1 && (n.matches?.("[data-lg-stage]") || n.querySelector?.("[data-lg-stage]"))))) {
        schedule(4);
      }
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-theme"] });
  }

  for (const query of ["(prefers-reduced-motion: reduce)", "(prefers-reduced-transparency: reduce)", "(prefers-contrast: more)", "(forced-colors: active)", "(prefers-color-scheme: dark)"]) {
    window.matchMedia(query).addEventListener?.("change", () => schedule(4));
  }
  window.addEventListener("resize", () => schedule(4), { passive: true });
  document.fonts?.ready?.then(() => schedule(4));
  schedule(6);

  window.piLiquidGlass = {
    openOverlay,
    get supported() { return supported; },
    sync: () => schedule(4)
  };
})();
