(() => {
  "use strict";
  const by = (id) => document.getElementById(id),
    scene = by("scene"),
    base = scene.querySelector("canvas");
  let phase = 1,
    heading = "潮汐之间",
    zoom = 1,
    dx = 0,
    dy = 0,
    drift = 0,
    cache,
    key;
  function artwork(w, h, ratio) {
    const page = document.createElement("canvas"),
      c = page.getContext("2d");
    page.width = w * ratio * 1.6;
    page.height = h * ratio * 1.6;
    c.scale(ratio, ratio);
    c.translate(0.3 * w, 0.3 * h);
    const [top, mid, haze, far, near, deep, sea, wave, sun, ink] = [
      [
        "#78cfe7",
        "#fee5b3",
        "#ffba7f",
        "#b39491",
        "#417b91",
        "#143353",
        "#70bec7",
        "#1b6582",
        "#fffbcd",
        "#0e3850",
      ],
      [
        "#8aa7dd",
        "#ffc3ae",
        "#ff936c",
        "#af7284",
        "#484e83",
        "#11294c",
        "#a189ac",
        "#275687",
        "#fff3bb",
        "#1f284e",
      ],
      [
        "#111a43",
        "#3a5688",
        "#bfafd3",
        "#606194",
        "#303d77",
        "#121d44",
        "#525e99",
        "#193966",
        "#fffaea",
        "#fffbe9",
      ],
    ][phase];
    const grad = (y, z, colors) => {
      let g = c.createLinearGradient(0, y, 0, z);
      colors.forEach((col, i) => g.addColorStop(i / (colors.length - 1), col));
      return g;
    };
    let seed = 177;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    function dot(x, y, r, color) {
      c.fillStyle = color;
      c.beginPath();
      c.arc(x, y, r, 0, 2 * Math.PI);
      c.fill();
    }
    function line(x, y, X, Y, col, width = 1) {
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(X, Y);
      c.lineWidth = width;
      c.strokeStyle = col;
      c.stroke();
    }
    const horizon = h * 0.565,
      u = Math.min(w, h * 0.86),
      x = w * 0.707,
      y = h * 0.443,
      r = u * 0.095;
    c.fillStyle = grad(-0.05 * h, horizon, [top, mid, haze]);
    c.fillRect(-w, -h, 3 * w, 3 * h);
    if (phase === 2)
      for (let i = 0; i < 240; i++) dot((rnd() * 1.6 - 0.3) * w, rnd() * h * 0.48, rnd() * 0.85, sun + "9a");
    let glow = c.createRadialGradient(x, y, r * 0.8, x, y, r * 3.6);
    glow.addColorStop(0, sun + "89");
    glow.addColorStop(1, sun + "00");
    dot(x, y, r * 3.6, glow);
    dot(x, y, r, sun);
    for (let i = 0; i < 88; i++) {
      let X = (rnd() * 1.65 - 0.4) * w,
        Y = (0.34 + rnd() * 0.21) * h;
      line(X, Y, X + rnd() * 0.2 * w, Y, sun + "38", 0.3 + rnd() * 1.35);
    }
    function ridge(color, off, amp, freq, side) {
      c.beginPath();
      c.moveTo(-w, horizon + 3);
      for (let i = -w; i <= 2 * w; i += 1.6) {
        let p = i / w,
          t = side === 1 ? p : 1 - p;
        let a = Math.max(0, 1 - t / 0.85);
        let noise =
          Math.cos(p * freq) * 0.18 +
          Math.sin(p * freq * 2.1) * 0.072 +
          Math.sin(p * freq * 5) * 0.04 +
          Math.sin(p * freq * 19) * 0.012 +
          rnd() * 0.018;
        c.lineTo(i, horizon - h * (off + amp * (a + noise) * Math.min(1, a * 3)));
      }
      c.lineTo(2 * w, horizon + 3);
      c.fillStyle = color;
      c.fill();
    }
    ridge(far, 0.005, 0.205, 10, 1);
    ridge(near, 0.002, 0.122, 13, -1);
    ridge(deep, 0, 0.104, 19, 1);
    c.fillStyle = grad(horizon, h * 1.1, [sea, wave, deep]);
    c.fillRect(-w, horizon, 3 * w, h);
    for (let i = 0; i < 4100; i++) {
      const t = rnd() ** 1.5,
        X = (rnd() * 1.6 - 0.3) * w,
        Y = horizon + t * h * 0.74;
      line(
        X,
        Y,
        X + (0.003 + rnd() * 0.07) * u * (0.48 + 3 * t),
        Y,
        (i % 2 ? deep : sun) + (i % 3 ? "23" : "38"),
        0.3 + t * 2,
      );
    }
    for (let i = 0; i < 540; i++) {
      const t = rnd() ** 2,
        X = x + (rnd() + rnd() - 1) * r * (0.7 + 2 * t),
        Y = horizon + t * h * 0.48;
      c.globalAlpha = 0.2 + 0.76 * (1 - t) * rnd();
      line(X, Y, X + (0.03 + rnd() * 0.6) * r, Y, sun, 0.6 + t * 2);
    }
    c.globalAlpha = 1;
    for (let i = 0; i < 6; i++) {
      let X = w * 0.23 + i * u * 0.034,
        Y = h * (0.37 - 0.021 * Math.sin(i)) - 0.02 * u * i,
        s = 2.7 + rnd() * 4;
      c.beginPath();
      c.moveTo(X - s, Y - s * 0.36);
      c.quadraticCurveTo(X - s * 0.4, Y - s * 0.47, X, Y);
      c.quadraticCurveTo(X + s * 0.24, Y - s * 0.6, X + s, Y - s * 0.69);
      c.strokeStyle = ink;
      c.lineWidth = 1.3;
      c.stroke();
    }
    const sx = 0.414 * w,
      sy = 0.717 * h,
      S = u * 0.00135;
    c.save();
    c.translate(sx, sy);
    c.scale(S, S);
    const path = (d, col) => {
      c.fillStyle = col;
      c.fill(new Path2D(d));
    };
    for (let i = 0; i < 55; i++) {
      let t = rnd();
      line(-52 + rnd() * 74, 5 + t * 98, rnd() * 28, 5 + t * 98, "#fef5ce49", 1.2);
    }
    line(-3, -140, -3, 0, deep, 2);
    path("M -7 -135 Q -25 -66 -59 -19 L -7 -12 Z", "#ffebc4");
    path("M 2 -129 L 44 -20 L 2 -13 Z", "#fffbeb");
    path("M -65 -9 H 54 L 42 3 H -44 Z", deep);
    line(-56, -7, 47, -7, sun, 2);
    path("M -3 -140 L -24 -136 L -3 -132Z", "#f85a40");
    c.restore();
    c.fillStyle = ink;
    c.textAlign = "center";
    c.font =
      "600 " +
      Math.min(u * 0.116, (w * 0.83) / Math.max(1, [...heading].length)) +
      "px 'Songti SC','Noto Serif CJK SC',serif";
    c.fillText(heading, w * 0.5, h * 0.241, w * 0.9);
    c.font = "500 " + Math.max(10, u * 0.019) + "px Georgia,serif";
    c.fillText("S   E   A   S   C   A   P   E      /      0 " + (phase + 1), w * 0.5, h * 0.241 + u * 0.065);
    const grain = document.createElement("canvas");
    grain.width = grain.height = 180;
    let g = grain.getContext("2d"),
      a = g.createImageData(180, 180);
    for (let i = 0; i < a.data.length; i += 4) {
      a.data[i] = a.data[i + 1] = a.data[i + 2] = rnd() > 0.5 ? 255 : 0;
      a.data[i + 3] = rnd() * 16;
    }
    g.putImageData(a, 0, 0);
    c.fillStyle = c.createPattern(grain, "repeat");
    c.fillRect(-w, -h, w * 3, h * 3);
    return page;
  }
  const { GlassTabs, GlassButtonGroup, SmartOrb, GlassActionButton, createStage, drag } = window.HejiGlass;
  const levels = by("levels"),
    meter = by("meter"),
    report = by("report"),
    test = by("test"),
    make = by("make");
  const modes = ["实色", "毛玻璃", "液态玻璃"],
    reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let timer,
    measurement,
    results = [],
    interrupted = false;
  function note(s) {
    clearTimeout(timer);
    by("note").textContent = s;
    by("note").hidden = false;
    timer = setTimeout(() => (by("note").hidden = true), 2200);
  }
  function draw() {
    const w = scene.clientWidth,
      h = scene.clientHeight;
    const d = Math.min(2, devicePixelRatio || 1, 4096 / (1.6 * Math.max(w, h)), Math.sqrt(4000000 / (w * h)));
    const k = JSON.stringify([w, h, phase, heading, d]);
    if (key !== k) {
      cache = artwork(w, h, d);
      key = k;
      base.width = Math.round(w * d);
      base.height = Math.round(h * d);
    }
    const c = base.getContext("2d");
    c.setTransform(d, 0, 0, d, 0, 0);
    const x = (0.5 - 0.8 * zoom) * w + dx + drift,
      y = (0.5 - 0.8 * zoom) * h + dy,
      width = 1.6 * w * zoom,
      height = 1.6 * h * zoom;
    c.drawImage(cache, x, y, width, height);
    return { source: cache, x, y, width, height };
  }
  function mark(n) {
    selectLevel(n);
    const b = levels.querySelectorAll("button")[n];
    levels.style.setProperty("--ind-w", b.offsetWidth + "px");
    levels.style.setProperty("--ind-x", b.offsetLeft + "px");
  }
  const selectLevel = GlassTabs(levels, (n) => stage.choose(n));
  const stage = createStage(scene, {
    draw,
    changed(actual, n, reason) {
      mark(actual);
      if (reason === "preference") measurement?.abort();
      if (!measurement && actual !== n && reason !== "init")
        note((reason === "slow" ? "画面不流畅" : "此档不可用") + "，已用" + modes[actual]);
    },
  });
  GlassTabs(by("sky"), (i) => {
    phase = i;
    scene.classList.toggle("night", i === 2);
    stage.sync(500);
  });
  function refresh() {
    const mx = (0.8 * zoom - 0.58) * scene.clientWidth,
      my = (0.8 * zoom - 0.5) * scene.clientHeight;
    dx = Math.max(-mx, Math.min(mx, dx));
    dy = Math.max(-my, Math.min(my, dy));
    by("reset").textContent = Math.round(zoom * 100) + "%";
    by("minus").disabled = zoom <= 0.8;
    by("plus").disabled = zoom >= 2;
    stage.sync();
  }
  GlassButtonGroup(by("tools"), (i) => {
    if (i === 1) {
      zoom = 1;
      dx = dy = 0;
    } else zoom = Math.max(0.8, Math.min(2, Math.round((zoom + i * 0.2 - 0.2) * 10) / 10));
    refresh();
  });
  drag(base, (s, x, y) => {
    if (!s.dragging) {
      s.a = dx;
      s.b = dy;
    }
    dx = s.a + x;
    dy = s.b + y;
    refresh();
  });
  const orb = SmartOrb(by("ask"), {
    read: () => heading,
    apply: (value) => {
      heading = value;
      refresh();
    },
    sync: stage.sync,
  });
  if (!("commandForElement" in HTMLButtonElement.prototype)) {
    for (const button of document.querySelectorAll('button[command="close"]')) {
      button.addEventListener("click", () => by(button.getAttribute("commandfor")).close());
    }
  }
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  GlassActionButton(make, {
    busyText: "生成中…",
    error: () => note("生成失败，请重试"),
    async run(caption) {
      if (!orb.commit()) return;
      orb.working(true);
      try {
        const result = document.createElement("canvas");
        result.width = 1080;
        result.height = 1440;
        result.getContext("2d").drawImage(artwork(540, 720, 2), -324, -432);
        const img = by("poster").querySelector("img");
        img.src = result.toDataURL("image/png");
        await Promise.all([img.decode(), wait(1050)]);
        caption("已生成");
        orb.done();
        await wait(570);
        by("poster").showModal();
      } finally {
        orb.working(false);
        stage.sync(500);
      }
    },
  });
  function showReport() {
    const body = report.querySelector("tbody");
    body.replaceChildren();
    by("status").textContent =
      (interrupted ? "测速中断，已丢弃本轮数据。" : "") +
      "当前使用" +
      ["实色背景", "CSS 毛玻璃", "WebGL2 实时折射"][stage.level];
    modes.forEach((s, i) => {
      const tr = body.insertRow(),
        r = results[i];
      for (const v of [
        s,
        ...(r
          ? [r.fps.toFixed(1) + " fps", r.p95.toFixed(1) + " ms", r.slow]
          : [r === null ? "不可用" : "待测", "—", "—"]),
      ])
        tr.insertCell().textContent = v;
    });
    test.disabled = reduce.matches;
    test.textContent = reduce.matches ? "减弱动效已开启" : results.length ? "重新测速" : "开始测速";
    if (!report.open) report.showModal();
  }
  meter.onclick = () => {
    if (measurement) {
      measurement.abort();
      return;
    }
    if (!make.disabled) showReport();
  };
  test.onclick = async () => {
    if (measurement || make.disabled || reduce.matches) return;
    report.close();
    measurement = new AbortController();
    const old = [zoom, dx, dy];
    meter.setAttribute("aria-label", "停止测速");
    meter.querySelector("span").textContent = "停止";
    scene.inert = true;
    levels.inert = true;
    zoom = 1;
    dx = dy = 0;
    refresh();
    try {
      results = await stage.measure({
        signal: measurement.signal,
        move: (f) => {
          drift = f * scene.clientWidth * 0.14;
        },
        reset() {
          drift = 0;
          [zoom, dx, dy] = old;
          refresh();
        },
      });
    } catch {
      measurement.abort();
    } finally {
      interrupted = measurement.signal.aborted;
      if (interrupted) results = [];
      scene.inert = false;
      levels.inert = false;
      measurement = null;
      meter.setAttribute("aria-label", "测速");
      meter.querySelector("span").textContent = "测速";
      showReport();
    }
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) measurement?.abort();
  });
  reduce.addEventListener("change", () => {
    if (report.open) showReport();
  });
  new ResizeObserver(() => {
    measurement?.abort();
    orb.dock();
    mark(stage.level);
    refresh();
  }).observe(scene);
  refresh();
})();
