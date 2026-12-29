/*
 * 3D 透视套圈摊位渲染器（Canvas 2D，高清 DPR 适配，支持浅色晴日集市 / 夜间星光夜市双主题）
 * 关键视觉细节：
 *   - 真实透视投影（近大远小），地面实时投影阴影提供清晰的距离感
 *   - 圆环拆分为「后半弧」与「前半弧」按深度穿插绘制：套中时奖品柱会真实穿过圆环中心孔！
 *   - 圆环带旋转高光斑（跟随 ring.spin 转动），肉眼可见旋转速度与飞行倾角
 *   - 命中/磕碰粒子火花、套中彩带礼花、屏幕物理微震动
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  var CAM = {
    x: 0,
    y: 102,
    z: -98,
    pitch: 0.46, // 更舒展的俯视角：三排奖品层次拉开、互不遮挡
    fovScale: 1.06,
  };

  function isDarkTheme() {
    var doc = root.document && root.document.documentElement;
    if (!doc) return false;
    var attr = doc.getAttribute("data-theme");
    if (attr === "dark") return true;
    if (attr === "light") return false;
    return !!(root.matchMedia && root.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  function themePalette(dark) {
    if (dark) {
      return {
        skyTop: "#13172b",
        skyMid: "#1b213c",
        skyBot: "#252946",
        canopyA: "#c93b4b",
        canopyB: "#f2c97d",
        bulbGlow: "rgba(255, 214, 120, 0.55)",
        bulbCore: "#fff4cf",
        backWall: "#221d33",
        backTrim: "#4a3d66",
        tableTop: "#493227",
        tableMid: "#39261d",
        tableFront: "#2a1b14",
        plankLine: "rgba(255, 212, 165, 0.1)",
        rail: "#6b4735",
        spot: "rgba(255, 224, 150, 0.14)",
        labelBg: "rgba(18, 22, 38, 0.84)",
        labelBorder: "rgba(255, 220, 150, 0.32)",
        labelInk: "#f7f3eb",
        pedestalTop: "#6d5243",
        pedestalSide: "#4d382d",
        aimColor: "#ffd166",
        aimSoft: "rgba(255, 209, 102, 0.36)",
        deckBg: "rgba(18, 21, 36, 0.52)",
        deckBorder: "rgba(255, 220, 150, 0.22)",
        hintInk: "rgba(247, 243, 235, 0.85)",
      };
    }
    return {
      skyTop: "#ffe9c7",
      skyMid: "#fff4e0",
      skyBot: "#f9e3c6",
      canopyA: "#e8534a",
      canopyB: "#fff8ec",
      bulbGlow: "rgba(255, 198, 92, 0.32)",
      bulbCore: "#fff7db",
      backWall: "#d99d68",
      backTrim: "#a86939",
      tableTop: "#e3b37d",
      tableMid: "#d1985e",
      tableFront: "#b57b42",
      plankLine: "rgba(110, 62, 22, 0.14)",
      rail: "#995c2c",
      spot: "rgba(255, 252, 235, 0.28)",
      labelBg: "rgba(255, 252, 246, 0.92)",
      labelBorder: "rgba(153, 92, 44, 0.28)",
      labelInk: "#3a2414",
      pedestalTop: "#f7e2c1",
      pedestalSide: "#c9965c",
      aimColor: "#e6533e",
      aimSoft: "rgba(230, 83, 62, 0.28)",
      deckBg: "rgba(255, 250, 242, 0.58)",
      deckBorder: "rgba(153, 92, 44, 0.2)",
      hintInk: "rgba(74, 46, 24, 0.78)",
    };
  }

  /**
   * 3D 世界坐标 (x, y, z) -> 屏幕像素坐标 (sx, sy, scale)
   */
  function project(x, y, z, w, h) {
    var dx = x - CAM.x;
    var dy = y - CAM.y;
    var dz = z - CAM.z;

    var cosP = Math.cos(CAM.pitch);
    var sinP = Math.sin(CAM.pitch);

    var ry = dy * cosP + dz * sinP;
    var rz = -dy * sinP + dz * cosP;
    var depth = Math.max(18, rz);

    var focal = Math.min(w, h * 0.62) * CAM.fovScale * 1.48;
    var scale = focal / depth;
    return {
      sx: w * 0.5 + dx * scale,
      sy: h * 0.34 - ry * scale,
      scale: scale,
      depth: depth,
    };
  }

  function createRenderer(canvas) {
    var ctx = canvas.getContext("2d");
    var width = 390;
    var height = 700;
    var dpr = 1;
    var shakeMag = 0;
    var particles = [];
    var callouts = [];
    var time = 0;

    function resize() {
      var rect = canvas.getBoundingClientRect();
      width = Math.max(300, rect.width || root.innerWidth || 390);
      height = Math.max(460, rect.height || root.innerHeight || 700);
      dpr = Math.min(2.5, root.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function addShake(amount) {
      shakeMag = Math.min(11, Math.max(shakeMag, amount));
    }

    function spawnSparks(wx, wy, wz, color, count, isWin) {
      var n = count || 12;
      var colors = isWin
        ? ["#ff6b57", "#ffd166", "#2ec4b6", "#ff9f1c", "#a78bfa", "#fff"]
        : [color || "#ffd166", "#fff4d6", "#ff9e7d"];
      for (var i = 0; i < n; i++) {
        var ang = (Math.PI * 2 * i) / n + (Math.random() - 0.5) * 0.4;
        var spd = (isWin ? 70 : 38) + Math.random() * (isWin ? 110 : 52);
        particles.push({
          x: wx,
          y: wy,
          z: wz,
          vx: Math.cos(ang) * spd,
          vy: (isWin ? 95 : 42) + Math.random() * (isWin ? 110 : 48),
          vz: Math.sin(ang) * spd,
          size: (isWin ? 4.5 : 3) + Math.random() * 2.8,
          color: colors[i % colors.length],
          life: 0,
          maxLife: (isWin ? 0.95 : 0.45) + Math.random() * 0.25,
          confetti: !!isWin,
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 12,
        });
      }
    }

    function addCallout(wx, wy, wz, text, tone) {
      callouts.push({
        x: wx,
        y: wy + 16,
        z: wz,
        text: text,
        tone: tone || "info", // win | hit | info
        life: 0,
        maxLife: tone === "win" ? 1.55 : 0.95,
      });
    }

    function updateEffects(dt) {
      time += dt;
      shakeMag = Math.max(0, shakeMag - dt * 26);

      for (var i = particles.length - 1; i >= 0; i--) {
        var p = particles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          particles.splice(i, 1);
          continue;
        }
        p.vy -= 380 * dt;
        p.x += p.vx * dt;
        p.y = Math.max(0.5, p.y + p.vy * dt);
        p.z += p.vz * dt;
        p.rot += p.vrot * dt;
      }

      for (var j = callouts.length - 1; j >= 0; j--) {
        var c = callouts[j];
        c.life += dt;
        c.y += dt * 16;
        if (c.life >= c.maxLife) callouts.splice(j, 1);
      }
    }

    function drawBackground(pal, dark) {
      var sky = ctx.createLinearGradient(0, 0, 0, height * 0.52);
      sky.addColorStop(0, pal.skyTop);
      sky.addColorStop(0.65, pal.skyMid);
      sky.addColorStop(1, pal.skyBot);
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, width, height);

      // 夜间繁星点缀
      if (dark) {
        ctx.fillStyle = "rgba(255, 245, 214, 0.45)";
        for (var s = 0; s < 18; s++) {
          var sx = ((s * 97 + 23) % 100) * 0.01 * width;
          var sy = ((s * 53 + 11) % 30) * 0.01 * height + 36;
          var twinkle = 0.4 + 0.6 * Math.sin(time * 2.2 + s * 1.7);
          ctx.globalAlpha = twinkle * 0.55;
          ctx.beginPath();
          ctx.arc(sx, sy, (s % 3 === 0) ? 1.6 : 1.0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }

      // 摊位背景板
      var bl = project(-86, 0, 228, width, height);
      var br = project(86, 0, 228, width, height);
      var tl = project(-86, 46, 228, width, height);
      var tr = project(86, 46, 228, width, height);

      ctx.fillStyle = pal.backWall;
      ctx.beginPath();
      ctx.moveTo(tl.sx, tl.sy);
      ctx.lineTo(tr.sx, tr.sy);
      ctx.lineTo(br.sx, br.sy);
      ctx.lineTo(bl.sx, bl.sy);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = pal.backTrim;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(tl.sx, tl.sy);
      ctx.lineTo(tr.sx, tr.sy);
      ctx.stroke();

      // 顶部彩旗 / 暖色夜市灯串
      var archY = Math.max(58, tl.sy - 4);
      ctx.strokeStyle = dark ? "rgba(255, 210, 130, 0.35)" : "rgba(168, 105, 57, 0.35)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(0, archY - 12);
      ctx.quadraticCurveTo(width * 0.5, archY + 18, width, archY - 12);
      ctx.stroke();

      var lamps = 9;
      for (var l = 0; l <= lamps; l++) {
        var t = l / lamps;
        var lx = width * (0.06 + t * 0.88);
        var sag = Math.sin(t * Math.PI) * 14;
        var ly = archY - 10 + sag;
        if (!dark && l < lamps) {
          // 浅色晴日集市：红白相间三角小彩旗
          var nx = width * (0.06 + ((l + 1) / lamps) * 0.88);
          var nly = archY - 10 + Math.sin(((l + 1) / lamps) * Math.PI) * 14;
          ctx.fillStyle = l % 2 === 0 ? pal.canopyA : pal.canopyB;
          ctx.beginPath();
          ctx.moveTo(lx, ly);
          ctx.lineTo(nx, nly);
          ctx.lineTo((lx + nx) * 0.5, (ly + nly) * 0.5 + 16);
          ctx.closePath();
          ctx.fill();
        }
        // 暖光灯珠
        var pulse = 0.85 + 0.15 * Math.sin(time * 3 + l * 0.9);
        ctx.fillStyle = pal.bulbGlow;
        ctx.beginPath();
        ctx.arc(lx, ly + 3, (dark ? 11 : 6) * pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = pal.bulbCore;
        ctx.beginPath();
        ctx.arc(lx, ly + 3, dark ? 3.4 : 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    function drawStallDeck(pal) {
      var fl = project(-82, 0, 8, width, height);
      var fr = project(82, 0, 8, width, height);
      var bl = project(-86, 0, 228, width, height);
      var br = project(86, 0, 228, width, height);

      // 两侧暖色地面背景（超出摊位桌边）
      ctx.fillStyle = pal.tableFront;
      ctx.fillRect(0, bl.sy, width, height - bl.sy);

      var deckGrad = ctx.createLinearGradient(0, bl.sy, 0, height);
      deckGrad.addColorStop(0, pal.tableTop);
      deckGrad.addColorStop(0.62, pal.tableMid);
      deckGrad.addColorStop(1, pal.tableFront);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(bl.sx, bl.sy);
      ctx.lineTo(br.sx, br.sy);
      ctx.lineTo(fr.sx + (fr.sx - br.sx) * 0.9, height + 20);
      ctx.lineTo(fl.sx + (fl.sx - bl.sx) * 0.9, height + 20);
      ctx.closePath();
      ctx.fillStyle = deckGrad;
      ctx.fill();
      ctx.clip();

      // 透视木板拼接纹路（裁剪在摊位台面内，不溢出两侧）
      ctx.strokeStyle = pal.plankLine;
      ctx.lineWidth = 1.2;
      for (var z = 34; z <= 216; z += 26) {
        var pl = project(-88, 0, z, width, height);
        var pr = project(88, 0, z, width, height);
        ctx.beginPath();
        ctx.moveTo(pl.sx, pl.sy);
        ctx.lineTo(pr.sx, pr.sy);
        ctx.stroke();
      }
      for (var x = -60; x <= 60; x += 24) {
        var nearP = project(x, 0, -24, width, height);
        var farP = project(x, 0, 228, width, height);
        ctx.beginPath();
        ctx.moveTo(nearP.sx, nearP.sy);
        ctx.lineTo(farP.sx, farP.sy);
        ctx.stroke();
      }

      // 前沿投掷警戒线（红白摊位边沿）
      var lineL = project(-84, 0, 22, width, height);
      var lineR = project(84, 0, 22, width, height);
      ctx.strokeStyle = "rgba(255, 107, 74, 0.45)";
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(lineL.sx, lineL.sy);
      ctx.lineTo(lineR.sx, lineR.sy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // 摊位左右护栏木边
      ctx.strokeStyle = pal.rail;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(bl.sx, bl.sy);
      ctx.lineTo(fl.sx + (fl.sx - bl.sx) * 0.9, height + 20);
      ctx.moveTo(br.sx, br.sy);
      ctx.lineTo(fr.sx + (fr.sx - br.sx) * 0.9, height + 20);
      ctx.stroke();
    }

    function drawPrizeShadow(prize, pal) {
      var base = project(prize.x, 0, prize.z, width, height);
      var r = prize.postRadius * base.scale * 2.1;
      ctx.save();
      // 柔和聚光圈
      ctx.fillStyle = pal.spot;
      ctx.beginPath();
      ctx.ellipse(base.sx, base.sy, r * 1.45, r * 0.56, 0, 0, Math.PI * 2);
      ctx.fill();
      // 底座阴影
      ctx.fillStyle = "rgba(0, 0, 0, 0.24)";
      ctx.beginPath();
      ctx.ellipse(base.sx, base.sy + 1, r, r * 0.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    function drawPrizeBody(prize, pal) {
      var wobX = (prize.wobbleX || 0) * 6;
      var wobZ = (prize.wobbleZ || 0) * 6;
      var base = project(prize.x, 0, prize.z, width, height);
      var top = project(prize.x + wobX, prize.postHeight, prize.z + wobZ, width, height);

      var baseR = prize.postRadius * base.scale * 1.65;
      var postR = prize.postRadius * base.scale * 1.05;
      var topR = prize.postRadius * top.scale * 1.02;

      ctx.save();
      if (prize.won) ctx.globalAlpha = 0.36;

      // 圆形底座
      ctx.fillStyle = pal.pedestalSide;
      ctx.beginPath();
      ctx.ellipse(base.sx, base.sy, baseR, baseR * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = pal.pedestalTop;
      ctx.beginPath();
      ctx.ellipse(base.sx, base.sy - 2.5, baseR * 0.9, baseR * 0.36, 0, 0, Math.PI * 2);
      ctx.fill();

      // 奖品瓶颈/立柱（真实可被圈套住的柱体）
      var postGrad = ctx.createLinearGradient(base.sx - postR, 0, base.sx + postR, 0);
      postGrad.addColorStop(0, shadeColor(prize.color, -26));
      postGrad.addColorStop(0.38, shadeColor(prize.color, 22));
      postGrad.addColorStop(1, shadeColor(prize.color, -32));
      ctx.fillStyle = postGrad;
      ctx.beginPath();
      ctx.moveTo(base.sx - postR, base.sy - 2);
      ctx.lineTo(top.sx - topR, top.sy);
      ctx.ellipse(top.sx, top.sy, topR, topR * 0.4, 0, Math.PI, 0, false);
      ctx.lineTo(base.sx + postR, base.sy - 2);
      ctx.ellipse(base.sx, base.sy - 2, postR, postR * 0.38, 0, 0, Math.PI, false);
      ctx.closePath();
      ctx.fill();

      // 顶冠高光
      ctx.fillStyle = shadeColor(prize.color, 35);
      ctx.beginPath();
      ctx.ellipse(top.sx, top.sy, topR, topR * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();

      // 顶冠上的奖品圆牌 + 图标
      var badgeR = Math.max(11, Math.min(20, top.scale * 5.2));
      var badgeY = top.sy - badgeR * 0.72;
      ctx.fillStyle = prize.won ? "#8e99a8" : "#fffdf8";
      ctx.strokeStyle = prize.color;
      ctx.lineWidth = Math.max(2, top.scale * 0.65);
      ctx.beginPath();
      ctx.arc(top.sx, badgeY, badgeR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.font = Math.round(badgeR * 1.15) + "px 'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(prize.emoji, top.sx, badgeY + 1);

      // 刚套中时的金色外光晕
      if (prize.highlight > 0) {
        ctx.strokeStyle = "rgba(255, 214, 102, " + (prize.highlight * 0.9) + ")";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(top.sx, badgeY, badgeR + (1 - prize.highlight) * 18, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawRingShadow(ring) {
      var ground = project(ring.x, 0.2, ring.z, width, height);
      var heightFactor = Math.max(0.45, 1 - ring.y / 140);
      var rx = ring.outerRadius * ground.scale * (0.95 + (1 - heightFactor) * 0.2);
      var ry = rx * 0.36;
      ctx.save();
      ctx.fillStyle = "rgba(0, 0, 0, " + (0.28 * heightFactor) + ")";
      ctx.beginPath();
      ctx.ellipse(ground.sx, ground.sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    /**
     * 绘制 3D 塑料圆环（half: 'all' | 'back' | 'front'）
     * 通过拆分 back / front 半弧，让套中时奖品立柱精准穿过圆环内部！
     */
    function drawRingArc(ring, half, alpha) {
      var p = project(ring.x, ring.y, ring.z, width, height);
      var rPx = (ring.innerRadius + ring.tubeRadius) * p.scale;
      var tubePx = Math.max(3.2, ring.tubeRadius * 2.15 * p.scale);

      // 3D 俯视 + 飞行 pitch 倾角决定椭圆扁平度；roll 决定椭圆画面旋转角
      var viewAngle = Math.max(0.24, Math.min(0.95, 0.36 + Math.sin(ring.pitch) * 0.42 + (ring.y / 160) * 0.14));
      var ry = rPx * viewAngle;

      var startAng = half === "back" ? Math.PI : 0;
      var endAng = half === "front" ? Math.PI : Math.PI * 2;

      ctx.save();
      if (alpha !== undefined) ctx.globalAlpha = alpha;
      ctx.translate(p.sx, p.sy);
      ctx.rotate(ring.roll * 0.85);

      // 外圈暗边（立体厚度感）
      ctx.strokeStyle = ring.color.rim;
      ctx.lineWidth = tubePx + 2.2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.ellipse(0, 1.4, rPx, ry, 0, startAng, endAng);
      ctx.stroke();

      // 塑料环主色
      ctx.strokeStyle = ring.color.main;
      ctx.lineWidth = tubePx;
      ctx.beginPath();
      ctx.ellipse(0, 0, rPx, ry, 0, startAng, endAng);
      ctx.stroke();

      // 高光条 + 随 spin 转动的反光点（肉眼可见圈在高速自旋！）
      ctx.strokeStyle = ring.color.hi;
      ctx.lineWidth = Math.max(1.4, tubePx * 0.34);
      ctx.beginPath();
      ctx.ellipse(0, -tubePx * 0.14, rPx * 0.97, ry * 0.95, 0, startAng, endAng);
      ctx.stroke();

      // 旋转高光珠（仅在对应半弧绘制）
      var spinNorm = ((ring.spin % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      var inHalf = half === "all" || (half === "front" ? spinNorm <= Math.PI : spinNorm > Math.PI);
      if (inHalf && ring.state === "flying") {
        var gx = Math.cos(spinNorm) * rPx;
        var gy = Math.sin(spinNorm) * ry;
        ctx.fillStyle = "rgba(255, 255, 255, 0.82)";
        ctx.beginPath();
        ctx.arc(gx, gy, Math.max(2, tubePx * 0.36), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    function drawRingTrail(ring) {
      if (!ring.trail || ring.trail.length < 2) return;
      ctx.save();
      for (var i = 1; i < ring.trail.length; i++) {
        var a = project(ring.trail[i - 1].x, ring.trail[i - 1].y, ring.trail[i - 1].z, width, height);
        var b = project(ring.trail[i].x, ring.trail[i].y, ring.trail[i].z, width, height);
        var t = i / ring.trail.length;
        ctx.strokeStyle = ring.color.hi;
        ctx.globalAlpha = t * 0.32;
        ctx.lineWidth = 2 + t * 4;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();
      }
      ctx.restore();
    }

    /**
     * 绘制辅助瞄准线（严格按难度与开关控制）或关闭辅助线时的轻方向提示。
     */
    function drawAimOverlay(dragState, difficulty, aimAssist, pal) {
      if (!dragState || !dragState.preview) return;
      var launch = dragState.preview;
      var Physics = root.RingTossPhysics;
      var traj = Physics.computeTrajectoryPreview(launch, 38, 0.032);
      if (!traj || traj.points.length < 2) return;

      ctx.save();
      if (aimAssist) {
        // 辅助瞄准开启：根据难度决定展示完整落点圈(easy) 或 中段抛物线(standard/challenge)
        var maxIdx = difficulty.aimStyle === "full"
          ? traj.points.length
          : difficulty.aimStyle === "arc"
            ? Math.max(4, Math.floor(traj.points.length * 0.72))
            : Math.max(4, Math.floor(traj.points.length * 0.45));

        ctx.strokeStyle = pal.aimColor;
        ctx.lineWidth = 2.6;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        for (var i = 0; i < maxIdx; i++) {
          var pt = project(traj.points[i].x, traj.points[i].y, traj.points[i].z, width, height);
          if (i === 0) ctx.moveTo(pt.sx, pt.sy);
          else ctx.lineTo(pt.sx, pt.sy);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // 落地预估圆环（新手难度始终完整展示；标准难度开启开关时也给淡淡的落点提示）
        if (traj.landing && (difficulty.aimStyle === "full" || difficulty.aimStyle === "arc")) {
          var lp = project(traj.landing.x, 0.4, traj.landing.z, width, height);
          var lr = (difficulty.ringInnerRadius || 7.4) * lp.scale;
          ctx.fillStyle = pal.aimSoft;
          ctx.beginPath();
          ctx.ellipse(lp.sx, lp.sy, lr, lr * 0.38, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = pal.aimColor;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(lp.sx, lp.sy, lr, lr * 0.38, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (difficulty.id !== "challenge") {
        // 辅助线关闭时（非真实挑战档），只在底部出手处画很短的方向力度指示箭，不剧透落点
        var p0 = project(traj.points[0].x, traj.points[0].y, traj.points[0].z, width, height);
        var idx = Math.min(4, traj.points.length - 1);
        var p1 = project(traj.points[idx].x, traj.points[idx].y, traj.points[idx].z, width, height);
        ctx.strokeStyle = pal.aimColor;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(p0.sx, p0.sy);
        ctx.lineTo(p1.sx, p1.sy);
        ctx.stroke();
      }
      ctx.restore();
    }

    /**
     * 绘制底部待投塑料圈与手指上滑引导
     */
    function drawReadyRing(state, pal) {
      if (state.ringsLeft <= 0 || state.activeRing) return;
      var Physics = root.RingTossPhysics;
      var palette = Physics.RING_COLORS[state.throwIndex % Physics.RING_COLORS.length];

      var drag = state.drag;
      var liftX = 0;
      var liftY = 0;
      var liftZ = 0;
      var pitch = -0.18;
      var roll = 0;
      if (drag && drag.active) {
        var up = Math.max(0, drag.startY - drag.currY);
        var side = drag.currX - drag.startX;
        liftX = Math.max(-18, Math.min(18, side * 0.14));
        liftY = Math.min(18, up * 0.1);
        liftZ = Math.min(14, up * 0.08);
        pitch = -0.22 - Math.min(0.28, up / 520);
        roll = Math.max(-0.32, Math.min(0.32, side / 320));
      }

      // 底部托盘半透明提示区
      var deckH = Math.min(138, Math.max(114, height * 0.18));
      var deckY = height - deckH - 10;
      ctx.save();
      drawRoundRect(ctx, 14, deckY, width - 28, deckH, 24);
      ctx.fillStyle = pal.deckBg;
      ctx.fill();
      ctx.strokeStyle = pal.deckBorder;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // 待投圆环直接安放在底部托盘中央，拖动时随手指向上抬起、倾斜！
      var ringCx = width * 0.5 + liftX * 2.8;
      var ringCy = deckY + deckH * 0.62 - liftY * 2.4;
      var rPx = Math.min(62, Math.max(44, width * 0.135)) * (1 - liftY * 0.008);
      var ryPx = rPx * Math.max(0.32, 0.42 + Math.sin(pitch) * 0.25);
      var tubePx = Math.max(8, rPx * 0.17);

      // 托盘内发光着陆光圈
      ctx.fillStyle = "rgba(255, 107, 74, 0.12)";
      ctx.beginPath();
      ctx.ellipse(width * 0.5, deckY + deckH * 0.66, rPx * 1.15, ryPx * 1.15, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(ringCx, ringCy);
      ctx.rotate(roll * 0.85);
      ctx.strokeStyle = palette.rim;
      ctx.lineWidth = tubePx + 2.4;
      ctx.beginPath();
      ctx.ellipse(0, 2, rPx, ryPx, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = palette.main;
      ctx.lineWidth = tubePx;
      ctx.beginPath();
      ctx.ellipse(0, 0, rPx, ryPx, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = palette.hi;
      ctx.lineWidth = Math.max(2.2, tubePx * 0.34);
      ctx.beginPath();
      ctx.ellipse(0, -tubePx * 0.16, rPx * 0.96, ryPx * 0.94, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // 力度能量条（拖动时在托盘上方柔和显示当前蓄力）
      if (drag && drag.active && drag.preview) {
        var pwr = drag.preview.power;
        var barW = Math.min(180, width * 0.44);
        var barX = (width - barW) * 0.5;
        var barY = deckY + 12;
        drawRoundRect(ctx, barX, barY, barW, 6, 3);
        ctx.fillStyle = "rgba(128, 128, 128, 0.25)";
        ctx.fill();
        drawRoundRect(ctx, barX, barY, Math.max(8, barW * pwr), 6, 3);
        ctx.fillStyle = pwr > 0.78 ? "#ff5a47" : pwr > 0.42 ? "#f5a623" : "#2bb573";
        ctx.fill();
      } else {
        var bob = Math.sin(time * 3.6) * 3;
        ctx.fillStyle = pal.hintInk;
        ctx.font = "700 12.5px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(_t("↑ 按住圈向上滑出 · 速度控远近，甩弧控旋转"), width * 0.5, deckY + 18 + bob * 0.35);
      }
      ctx.restore();
    }

    function drawParticles() {
      for (var i = 0; i < particles.length; i++) {
        var pt = particles[i];
        var proj = project(pt.x, pt.y, pt.z, width, height);
        var alpha = Math.max(0, 1 - pt.life / pt.maxLife);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(proj.sx, proj.sy);
        ctx.rotate(pt.rot);
        ctx.fillStyle = pt.color;
        if (pt.confetti) {
          ctx.fillRect(-pt.size, -pt.size * 0.5, pt.size * 2, pt.size);
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, pt.size * 0.7, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    function drawCallouts() {
      for (var i = 0; i < callouts.length; i++) {
        var c = callouts[i];
        var proj = project(c.x, c.y, c.z, width, height);
        var alpha = Math.max(0, 1 - Math.pow(c.life / c.maxLife, 1.8));
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = (c.tone === "win" ? "800 17px" : "700 13.5px") + " -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
        var tw = ctx.measureText(c.text).width + 20;
        var th = c.tone === "win" ? 32 : 25;
        drawRoundRect(ctx, proj.sx - tw * 0.5, proj.sy - th * 0.5, tw, th, th * 0.5);
        ctx.fillStyle = c.tone === "win" ? "#ff5a47" : c.tone === "hit" ? "#f59e0b" : "rgba(30, 35, 50, 0.8)";
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(c.text, proj.sx, proj.sy + 0.5);
        ctx.restore();
      }
    }

    // 奖品静止时在屏幕上占的范围（底座到顶上圆牌），名字小签据此避让
    function prizeGeometry(prize) {
      var base = project(prize.x, 0, prize.z, width, height);
      var top = project(prize.x, prize.postHeight, prize.z, width, height);
      var baseR = prize.postRadius * base.scale * 1.65;
      var badgeR = Math.max(11, Math.min(20, top.scale * 5.2));
      var badgeY = top.sy - badgeR * 0.72;
      var half = Math.max(baseR, badgeR) + 2;
      return {
        base: base,
        baseR: baseR,
        badgeR: badgeR,
        badgeY: badgeY,
        body: { x: Math.min(base.sx, top.sx) - half, y: badgeY - badgeR - 2, w: Math.abs(base.sx - top.sx) + half * 2, h: base.sy + baseR * 0.42 - (badgeY - badgeR - 2) },
      };
    }

    function rectsOverlap(a, b) {
      return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    }

    // 名字小签：默认贴在底座前方；会被更近一排的奖品柱挡住（或和别的小签相撞）时，挪到自己圆牌上方
    function layoutPrizeLabels(prizes) {
      var shown = prizes.filter(function (p) { return !p.won; });
      var geos = shown.map(prizeGeometry);
      var order = shown.map(function (p, i) { return i; }).sort(function (a, b) { return shown[b].z - shown[a].z; });
      var placed = [];
      order.forEach(function (i) {
        var prize = shown[i];
        var geo = geos[i];
        var fontSize = Math.max(9.5, Math.min(12, geo.base.scale * 2.8));
        var font = "700 " + fontSize + "px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
        ctx.font = font;
        var maxLen = /[\u3400-\u9fff]/.test(prize.name) ? 6 : 10; // 英文名字母窄，放宽到 10 个字符
        var text = prize.name.length > maxLen ? prize.name.slice(0, maxLen) + "…" : prize.name;
        var tw = ctx.measureText(text).width + 10;
        var th = fontSize + 6;
        var below = { x: geo.base.sx - tw * 0.5, y: geo.base.sy + geo.baseR * 0.42 + 3, w: tw, h: th };
        var above = { x: geo.base.sx - tw * 0.5, y: geo.badgeY - geo.badgeR - 4 - th, w: tw, h: th };
        function blocked(rect) {
          for (var k = 0; k < shown.length; k++) {
            if (k !== i && shown[k].z < prize.z && rectsOverlap(rect, geos[k].body)) return true;
          }
          for (var m = 0; m < placed.length; m++) if (rectsOverlap(rect, placed[m].rect)) return true;
          return false;
        }
        var rect = blocked(below) && !blocked(above) ? above : below;
        placed.push({ text: text, font: font, rect: rect, prize: prize });
      });
      return placed;
    }

    function drawPrizeLabels(prizes, pal) {
      layoutPrizeLabels(prizes).forEach(function (label) {
        var r = label.rect;
        ctx.save();
        ctx.font = label.font;
        drawRoundRect(ctx, r.x, r.y, r.w, r.h, r.h * 0.5);
        ctx.fillStyle = pal.labelBg;
        ctx.fill();
        ctx.strokeStyle = pal.labelBorder;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = pal.labelInk;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label.text, r.x + r.w * 0.5, r.y + r.h * 0.5 + 0.5);
        ctx.restore();
      });
    }

    function render(state) {
      var dark = isDarkTheme();
      var pal = themePalette(dark);

      ctx.save();
      if (shakeMag > 0.15) {
        var sx = (Math.random() - 0.5) * shakeMag * 2;
        var sy = (Math.random() - 0.5) * shakeMag * 1.6;
        ctx.translate(sx, sy);
      }

      drawBackground(pal, dark);
      drawStallDeck(pal);

      // 所有奖品的地面阴影与光圈
      for (var i = 0; i < state.prizes.length; i++) {
        drawPrizeShadow(state.prizes[i], pal);
      }

      // 所有已落地圆环和飞行圆环的地面阴影
      var allRings = state.landedRings.slice();
      if (state.activeRing) allRings.push(state.activeRing);
      for (var r = 0; r < allRings.length; r++) {
        drawRingShadow(allRings[r]);
      }

      // 辅助瞄准线（在奖品之前画地面落点，不遮挡奖品主体）
      if (state.drag && state.drag.active) {
        drawAimOverlay(state.drag, state.difficulty, state.aimAssist, pal);
      }

      // 按 z 从远到近排序绘制「奖品 + 穿过奖品的圆环半弧」
      var drawItems = [];
      for (var pIdx = 0; pIdx < state.prizes.length; pIdx++) {
        drawItems.push({ kind: "prize", z: state.prizes[pIdx].z, item: state.prizes[pIdx] });
      }
      for (var rIdx = 0; rIdx < allRings.length; rIdx++) {
        var ring = allRings[rIdx];
        var ringAlpha = ring.fadeAlpha !== undefined ? ring.fadeAlpha : 1;
        // 后半弧略靠后，前半弧略靠前 -> 自动把奖品柱夹在圆环中间！
        drawItems.push({ kind: "ring-back", z: ring.z + ring.innerRadius * 0.45, item: ring, alpha: ringAlpha });
        drawItems.push({ kind: "ring-front", z: ring.z - ring.innerRadius * 0.45, item: ring, alpha: ringAlpha });
      }
      drawItems.sort(function (a, b) { return b.z - a.z; });

      for (var d = 0; d < drawItems.length; d++) {
        var entry = drawItems[d];
        if (entry.kind === "prize") {
          drawPrizeBody(entry.item, pal);
        } else if (entry.kind === "ring-back") {
          if (entry.item === state.activeRing) drawRingTrail(entry.item);
          drawRingArc(entry.item, "back", entry.alpha);
        } else {
          drawRingArc(entry.item, "front", entry.alpha);
        }
      }

      // 名字小签最后统一画，任何奖品柱都挡不住它
      drawPrizeLabels(state.prizes, pal);

      drawParticles();
      drawCallouts();
      drawReadyRing(state, pal);

      ctx.restore();
    }

    function getSize() {
      return { width: width, height: height };
    }

    return {
      resize: resize,
      render: render,
      updateEffects: updateEffects,
      addShake: addShake,
      spawnSparks: spawnSparks,
      addCallout: addCallout,
      getSize: getSize,
      project: project,
    };
  }

  function drawRoundRect(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function shadeColor(hex, percent) {
    var clean = String(hex || "#e87a48").replace("#", "");
    if (clean.length !== 6) return hex;
    var num = parseInt(clean, 16);
    var r = Math.max(0, Math.min(255, ((num >> 16) & 255) + percent));
    var g = Math.max(0, Math.min(255, ((num >> 8) & 255) + percent));
    var b = Math.max(0, Math.min(255, (num & 255) + percent));
    return "rgb(" + r + "," + g + "," + b + ")";
  }

  root.RingTossRenderer = {
    createRenderer: createRenderer,
    project: project,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
