/*
 * 真实 3D 套圈物理引擎（单位：cm / s）
 * --------------------------------------------------------------
 * 坐标系：
 *   x : 左右（-70 ~ +70 cm）
 *   y : 相对摊位桌面的高度（桌面 y = 0）
 *   z : 纵深（出手点 z ≈ -26 cm，近排 74 cm，中排 126 cm，远排 180 cm，背板 232 cm）
 *
 * 物理特性：
 *   1. 手指从圈上滑的速度、距离、方向角与甩弧曲率 -> 真实映射为 (vx, vy, vz) + 自旋 vspin + 飞行倾角 (pitch, roll)
 *   2. 固定时间步长 (1/240 s) 子步进，杜绝薄圆环穿模
 *   3. 陀螺稳定效应：旋转越稳，飞行中翻滚越平缓
 *   4. 真实圆环-奖品碰撞：
 *      - 圈内孔真正罩过奖品顶部并下落：进入 encircling 状态，下落过程内壁与奖品柱摩擦/轻撞，最终稳稳套中！
 *      - 擦到奖品顶沿：按偏心距产生磕碰反弹（可能磕飞，也可能轻磕后晃进奖品柱）
 *      - 撞到奖品侧面：弹飞并使奖品晃动
 *      - 落地弹跳与桌面摩擦滑行，每次碰撞/弹跳/卡口/套中都发出带力度强度的物理事件
 */
(function (root) {
  "use strict";

  var GRAVITY = -760; // cm/s^2（真实重力微调，空中弧线清晰有手感）
  var AIR_DRAG = 0.24; // 1/s
  var SUBSTEP = 1 / 240;
  var RING_TUBE_RADIUS = 0.78;
  var STALL_HALF_WIDTH = 72;
  var STALL_BACK_Z = 228;
  var LAUNCH_ORIGIN = { x: 0, y: 30, z: -26 };

  var RING_COLORS = [
    { main: "#ff5a47", hi: "#ff9e8e", rim: "#b92818" },
    { main: "#2bb573", hi: "#7ce4b0", rim: "#157347" },
    { main: "#f5a623", hi: "#ffd97d", rim: "#a96707" },
    { main: "#3b8beb", hi: "#91c4ff", rim: "#1a529c" },
    { main: "#e0569c", hi: "#ff9ece", rim: "#96245d" },
  ];

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  /**
   * 根据手指从圈往上滑的轨迹样本计算出手初速度、方向、旋转与倾角。
   * samples: [{ x, y, t }] (屏幕像素坐标，y 向下增大，上滑即 dy < 0)
   * options: { viewportHeight, viewportWidth, grabOffsetX }
   */
  function computeLaunchFromSwipe(samples, options) {
    var opts = options || {};
    var vh = Math.max(420, Number(opts.viewportHeight) || 720);
    var vw = Math.max(300, Number(opts.viewportWidth) || 390);
    if (!Array.isArray(samples) || samples.length < 2) return null;

    var first = samples[0];
    var last = samples[samples.length - 1];
    var totalDx = last.x - first.x;
    var totalDy = last.y - first.y; // 上滑为负
    var upwardPx = -totalDy;
    if (upwardPx < 24) return null; // 上滑距离太短，不算有效出手

    // 取离手前 140ms 内的瞬时速度（模拟甩腕离手瞬间的发力）
    var cutoff = last.t - 140;
    var tailIdx = 0;
    for (var i = samples.length - 1; i >= 0; i--) {
      tailIdx = i;
      if (samples[i].t <= cutoff) break;
    }
    var tail = samples[tailIdx];
    var tailDt = Math.max(0.025, (last.t - tail.t) / 1000);
    var totalDt = Math.max(0.04, (last.t - first.t) / 1000);

    var tailUpSpeed = Math.max(0, -(last.y - tail.y) / tailDt);
    var avgUpSpeed = upwardPx / totalDt;
    // 结合离手速度(68%)与上滑幅度(32%)，既跟速度灵敏响应，又不会因为轻慢拖长或快抖误判
    var normSpeed = clamp((tailUpSpeed * 0.72 + avgUpSpeed * 0.28) / (vh * 2.15), 0, 1.35);
    var normDist = clamp(upwardPx / (vh * 0.44), 0, 1.25);
    var power = clamp(normSpeed * 0.68 + normDist * 0.32, 0.08, 1.15);

    // 抛射深度与高度：power 0.12 -> 近排(~54cm), 0.52 -> 中排(~118cm), 0.95 -> 远排(~184cm)
    var vz = 114 + power * 222;
    var vy = 148 + power * 126;

    // 左右方向：由整体与末段滑动偏角共同决定
    var tailDx = last.x - tail.x;
    var tailDy = Math.min(-18, last.y - tail.y);
    var angleTotal = totalDx / Math.max(48, upwardPx);
    var angleTail = tailDx / Math.max(36, -tailDy);
    var aimRatio = clamp(angleTotal * 0.55 + angleTail * 0.45, -0.78, 0.78);
    var vx = aimRatio * (vz * 0.62);

    // 计算滑动曲率（手腕横向甩弧）+ 握圈偏心 -> 控制圈的自旋与飞行倾角
    var mid = samples[Math.floor((tailIdx + samples.length - 1) / 2)];
    var expectedMidX = (first.x + last.x) * 0.5;
    var curvePx = (mid.x - expectedMidX) / (vw * 0.16);
    var grabOffset = clamp(Number(opts.grabOffsetX) || 0, -1, 1);

    // 基础自旋让圈在空中更逼真；横向甩弧和偏心握圈增加额外旋转和侧倾
    var spinSign = (curvePx + grabOffset * 0.5 + aimRatio * 0.25) >= 0 ? 1 : -1;
    var spinMag = 4.2 + power * 6.5 + Math.min(8, Math.abs(curvePx) * 5.2 + Math.abs(grabOffset) * 3.5);
    var vspin = spinSign * spinMag;

    var roll = clamp(aimRatio * 0.24 + curvePx * 0.22, -0.42, 0.42);
    var pitch = clamp(-0.22 - power * 0.16, -0.45, -0.1);
    var vroll = clamp(curvePx * 1.4, -2.4, 2.4);
    var vpitch = clamp(0.65 + (1 - Math.min(1, spinMag / 14)) * 1.1, 0.35, 2.1);

    return {
      vx: vx,
      vy: vy,
      vz: vz,
      pitch: pitch,
      roll: roll,
      vpitch: vpitch,
      vroll: vroll,
      vspin: vspin,
      power: clamp(power, 0, 1),
      aimRatio: aimRatio,
      startX: clamp(grabOffset * 10, -12, 12),
    };
  }

  /**
   * 拖拽中实时把当前滑动向量转为「预估出手参数」（供瞄准辅助线或方向箭头使用）。
   */
  function previewLaunchFromDrag(start, current, samples, options) {
    if (!start || !current) return null;
    var dy = start.y - current.y;
    if (dy < 16) return null;
    var list = (samples && samples.length >= 2) ? samples : [start, current];
    return computeLaunchFromSwipe(list, options);
  }

  /**
   * 创建一个处于飞行状态的 3D 圆环实体。
   */
  function createRing(launch, config) {
    var cfg = config || {};
    var innerRadius = Number(cfg.ringInnerRadius) || 7.4;
    var palette = RING_COLORS[(cfg.colorIndex || 0) % RING_COLORS.length];
    return {
      id: "ring-" + Date.now() + "-" + Math.floor(Math.random() * 10000),
      x: LAUNCH_ORIGIN.x + (launch.startX || 0),
      y: LAUNCH_ORIGIN.y,
      z: LAUNCH_ORIGIN.z,
      vx: launch.vx,
      vy: launch.vy,
      vz: launch.vz,
      pitch: launch.pitch,
      roll: launch.roll,
      spin: 0,
      vpitch: launch.vpitch,
      vroll: launch.vroll,
      vspin: launch.vspin,
      innerRadius: innerRadius,
      tubeRadius: RING_TUBE_RADIUS,
      outerRadius: innerRadius + RING_TUBE_RADIUS * 2,
      color: palette,
      hitForgiveness: Number(cfg.hitForgiveness) || 1.0,
      state: "flying", // flying | settling | settled
      encirclingPrizeId: null,
      wonPrizeId: null,
      bounces: 0,
      prizeHits: 0,
      lastHitCooldown: 0,
      age: 0,
      restTimer: 0,
      trail: [],
    };
  }

  /**
   * 预演抛物线轨迹（纯运动学采样，供新手辅助线显示）。
   */
  function computeTrajectoryPreview(launch, steps, stepDt) {
    if (!launch) return null;
    var n = steps || 36;
    var dt = stepDt || 0.032;
    var x = LAUNCH_ORIGIN.x + (launch.startX || 0);
    var y = LAUNCH_ORIGIN.y;
    var z = LAUNCH_ORIGIN.z;
    var vx = launch.vx;
    var vy = launch.vy;
    var vz = launch.vz;
    var points = [{ x: x, y: y, z: z }];
    var landing = null;

    for (var i = 0; i < n; i++) {
      var drag = Math.max(0, 1 - AIR_DRAG * dt);
      vx *= drag;
      vz *= drag;
      vy += GRAVITY * dt;
      var nx = x + vx * dt;
      var ny = y + vy * dt;
      var nz = z + vz * dt;
      if (ny <= RING_TUBE_RADIUS) {
        var frac = (y - RING_TUBE_RADIUS) / Math.max(0.001, y - ny);
        landing = {
          x: x + (nx - x) * frac,
          y: RING_TUBE_RADIUS,
          z: z + (nz - z) * frac,
        };
        points.push(landing);
        break;
      }
      x = nx; y = ny; z = nz;
      points.push({ x: x, y: y, z: z });
    }
    return { points: points, landing: landing };
  }

  /**
   * 单次物理推进（内部自动按 1/240s 子步进），返回这一帧触发的物理事件列表：
   *   { type: 'hit' | 'bounce' | 'settle' | 'win' | 'miss', intensity, x, y, z, prizeId?, prizeName? }
   */
  function stepRing(ring, prizes, dt) {
    var events = [];
    if (!ring || ring.state === "settled") return events;

    var clampedDt = clamp(dt, 0.001, 0.05);
    var steps = Math.max(1, Math.ceil(clampedDt / SUBSTEP));
    var h = clampedDt / steps;

    for (var s = 0; s < steps; s++) {
      if (ring.state === "settled") break;
      ring.age += h;
      if (ring.lastHitCooldown > 0) ring.lastHitCooldown = Math.max(0, ring.lastHitCooldown - h);

      var prevY = ring.y;

      // 1. 重力 & 空气阻力
      var drag = Math.max(0, 1 - AIR_DRAG * h);
      ring.vx *= drag;
      ring.vz *= drag;
      ring.vy += GRAVITY * h;

      // 2. 旋转 & 陀螺稳定性（转速越高，空中倾角越稳）
      var gyroDamp = Math.min(3.4, 0.9 + Math.abs(ring.vspin) * 0.14);
      ring.vpitch *= Math.max(0, 1 - gyroDamp * 0.35 * h);
      ring.vroll *= Math.max(0, 1 - gyroDamp * 0.35 * h);
      ring.vspin *= Math.max(0, 1 - 0.35 * h);

      ring.x += ring.vx * h;
      ring.y += ring.vy * h;
      ring.z += ring.vz * h;
      ring.pitch += ring.vpitch * h;
      ring.roll += ring.vroll * h;
      ring.spin += ring.vspin * h;

      // 限制倾角范围避免数值发散
      ring.pitch = clamp(ring.pitch, -1.2, 1.2);
      ring.roll = clamp(ring.roll, -1.2, 1.2);

      // 3. 摊位左右护栏 & 背板碰撞
      if (ring.x < -STALL_HALF_WIDTH) {
        ring.x = -STALL_HALF_WIDTH;
        ring.vx = Math.abs(ring.vx) * 0.45;
        emitEvent(events, ring, "bounce", clamp(Math.abs(ring.vx) / 140, 0.15, 0.6));
      } else if (ring.x > STALL_HALF_WIDTH) {
        ring.x = STALL_HALF_WIDTH;
        ring.vx = -Math.abs(ring.vx) * 0.45;
        emitEvent(events, ring, "bounce", clamp(Math.abs(ring.vx) / 140, 0.15, 0.6));
      }
      if (ring.z > STALL_BACK_Z) {
        ring.z = STALL_BACK_Z;
        ring.vz = -Math.abs(ring.vz) * 0.38;
        emitEvent(events, ring, "bounce", clamp(Math.abs(ring.vz) / 160, 0.2, 0.7));
      }

      // 4. 圆环 vs 每个奖品的真实 3D 碰撞
      var tiltMag = Math.hypot(ring.pitch, ring.roll);
      var effectiveInner = ring.innerRadius * Math.max(0.58, Math.cos(Math.min(1.05, tiltMag))) * ring.hitForgiveness;

      for (var i = 0; i < prizes.length; i++) {
        var prize = prizes[i];
        if (prize.won) continue;

        var dx = ring.x - prize.x;
        var dz = ring.z - prize.z;
        var dist = Math.hypot(dx, dz);
        var nx = dist > 0.001 ? dx / dist : 1;
        var nz = dist > 0.001 ? dz / dist : 0;

        var crownY = prize.postHeight;
        var clearance = effectiveInner - prize.postRadius;

        // 4A. 正在从上方掠过或进入奖品顶部高度区间
        var crossingTop = prevY >= crownY - 1.2 && ring.y <= crownY + ring.tubeRadius + 1.4 && ring.vy <= 15;
        if (crossingTop && dist < ring.outerRadius + prize.postRadius) {
          if (clearance > 0.4 && dist <= clearance - ring.tubeRadius * 0.25) {
            // 圈孔干净地套过了奖品顶冠！
            if (ring.encirclingPrizeId !== prize.id) {
              ring.encirclingPrizeId = prize.id;
              ring.vx *= 0.62;
              ring.vz *= 0.62;
              ring.vpitch *= 0.5;
              ring.vroll *= 0.5;
              nudgePrize(prize, ring.vx * 0.002, ring.vz * 0.002);
              events.push({
                type: "settle",
                intensity: 0.65,
                x: ring.x,
                y: crownY,
                z: ring.z,
                prizeId: prize.id,
                prizeName: prize.name,
              });
            }
          } else if (ring.encirclingPrizeId !== prize.id) {
            // 砸到了奖品顶沿！
            var impactSpeed = Math.hypot(ring.vx, ring.vy, ring.vz);
            var hitStrength = clamp(impactSpeed / 260, 0.28, 1.0);
            var nearCenter = clearance > 0 && dist < clearance + ring.tubeRadius * 1.45 && Math.abs(ring.vy) < 260;

            if (nearCenter && tiltMag < 0.72) {
              // 擦内边！产生真实「磕一下再滑进/滑出」的不确定感
              ring.y = crownY + ring.tubeRadius * 0.55;
              ring.vy = Math.abs(ring.vy) * 0.24 + 28;
              // 稍微向中心或向外偏转取决于水平速度与偏心
              var inwardPull = (clearance + ring.tubeRadius - dist) * 14;
              ring.vx = ring.vx * 0.42 - nx * inwardPull * 0.35;
              ring.vz = ring.vz * 0.42 - nz * inwardPull * 0.35;
              ring.vpitch += nz * 2.8;
              ring.vroll -= nx * 2.8;
            } else {
              // 外缘或偏心重砸顶部：明显弹开并翻滚
              ring.y = crownY + ring.tubeRadius + 0.6;
              ring.vy = Math.max(46, Math.abs(ring.vy) * 0.48);
              var kick = 48 + impactSpeed * 0.28;
              ring.vx = ring.vx * 0.45 + nx * kick;
              ring.vz = ring.vz * 0.45 + nz * kick;
              ring.vpitch += (nz * 4.5 + (Math.random() - 0.5) * 1.6);
              ring.vroll += (-nx * 4.5 + (Math.random() - 0.5) * 1.6);
            }
            ring.prizeHits += 1;
            nudgePrize(prize, -nx * hitStrength * 0.36, -nz * hitStrength * 0.36);
            if (ring.lastHitCooldown <= 0) {
              ring.lastHitCooldown = 0.055;
              events.push({
                type: "hit",
                intensity: hitStrength,
                x: ring.x,
                y: crownY,
                z: ring.z,
                prizeId: prize.id,
                prizeName: prize.name,
              });
            }
          }
        }

        // 4B. 处于奖品高度以下：区分「已经套在柱上（内壁限位）」与「在柱外撞到侧面」
        if (ring.y < crownY - 0.6) {
          if (ring.encirclingPrizeId === prize.id) {
            var maxOffset = Math.max(0.5, ring.innerRadius - prize.postRadius - ring.tubeRadius * 0.25);
            if (dist > maxOffset) {
              // 圈内壁撞到了奖品柱身：限制在柱内并消耗能量
              ring.x = prize.x + nx * maxOffset;
              ring.z = prize.z + nz * maxOffset;
              var radialOut = ring.vx * nx + ring.vz * nz;
              if (radialOut > 0) {
                ring.vx -= 1.32 * radialOut * nx;
                ring.vz -= 1.32 * radialOut * nz;
                ring.vx *= 0.72;
                ring.vz *= 0.72;
                ring.vpitch += nz * 1.4;
                ring.vroll -= nx * 1.4;
                nudgePrize(prize, nx * clamp(radialOut / 180, 0.06, 0.25), nz * clamp(radialOut / 180, 0.06, 0.25));
                if (radialOut > 28 && ring.lastHitCooldown <= 0) {
                  ring.lastHitCooldown = 0.065;
                  events.push({
                    type: "hit",
                    intensity: clamp(radialOut / 170, 0.2, 0.65),
                    x: ring.x,
                    y: ring.y,
                    z: ring.z,
                    prizeId: prize.id,
                    prizeName: prize.name,
                  });
                }
              }
            }
          } else {
            // 圈在奖品外面：外缘撞击奖品柱身
            var minSideDist = ring.outerRadius + prize.postRadius;
            if (dist < minSideDist) {
              ring.x = prize.x + nx * minSideDist;
              ring.z = prize.z + nz * minSideDist;
              var radialIn = ring.vx * nx + ring.vz * nz;
              if (radialIn < 0) {
                var sideStrength = clamp(Math.abs(radialIn) / 210, 0.25, 0.95);
                ring.vx -= 1.45 * radialIn * nx;
                ring.vz -= 1.45 * radialIn * nz;
                ring.vy += Math.abs(radialIn) * 0.14;
                ring.vpitch += nz * 3.2;
                ring.vroll -= nx * 3.2;
                ring.prizeHits += 1;
                nudgePrize(prize, -nx * sideStrength * 0.32, -nz * sideStrength * 0.32);
                if (ring.lastHitCooldown <= 0) {
                  ring.lastHitCooldown = 0.06;
                  events.push({
                    type: "hit",
                    intensity: sideStrength,
                    x: ring.x,
                    y: ring.y,
                    z: ring.z,
                    prizeId: prize.id,
                    prizeName: prize.name,
                  });
                }
              }
            }
          }
        }
      }

      // 5. 桌面碰撞、弹跳与滑动摩擦
      var floorY = ring.tubeRadius + Math.min(3.5, tiltMag * ring.innerRadius * 0.25);
      if (ring.y <= floorY) {
        ring.y = floorY;
        if (ring.vy < -28) {
          var bounceStrength = clamp(Math.abs(ring.vy) / 280, 0.16, 0.82);
          ring.vy = -ring.vy * (ring.encirclingPrizeId ? 0.24 : 0.36);
          ring.vx *= 0.72;
          ring.vz *= 0.72;
          ring.pitch *= 0.55;
          ring.roll *= 0.55;
          ring.vpitch *= 0.45;
          ring.vroll *= 0.45;
          ring.vspin *= 0.74;
          ring.bounces += 1;
          emitEvent(events, ring, "bounce", bounceStrength);
        } else {
          // 贴地滑行阻尼
          ring.vy = 0;
          var friction = ring.encirclingPrizeId ? 9.5 : 5.8;
          var factor = Math.max(0, 1 - friction * h);
          ring.vx *= factor;
          ring.vz *= factor;
          ring.pitch *= Math.max(0, 1 - 12 * h);
          ring.roll *= Math.max(0, 1 - 12 * h);
          ring.vpitch *= Math.max(0, 1 - 14 * h);
          ring.vroll *= Math.max(0, 1 - 14 * h);
          ring.vspin *= Math.max(0, 1 - 8 * h);
          ring.state = "settling";
        }
      }

      // 6. 静止判定 -> 最终确认是否真的套中奖品
      var speed = Math.hypot(ring.vx, ring.vy, ring.vz);
      var angSpeed = Math.hypot(ring.vpitch, ring.vroll);
      if ((ring.y <= floorY + 0.8 && speed < 8 && angSpeed < 0.4) || ring.age > 4.2) {
        ring.restTimer += h;
        if (ring.restTimer >= 0.16 || ring.age > 4.2) {
          ring.vx = 0; ring.vy = 0; ring.vz = 0;
          ring.pitch = 0; ring.roll = 0;
          ring.vpitch = 0; ring.vroll = 0; ring.vspin = 0;
          ring.y = ring.tubeRadius;
          ring.state = "settled";

          var caught = verifyCatch(ring, prizes);
          if (caught) {
            ring.wonPrizeId = caught.id;
            caught.won = true;
            caught.highlight = 1;
            events.push({
              type: "win",
              intensity: 1.0,
              x: caught.x,
              y: ring.tubeRadius,
              z: caught.z,
              prizeId: caught.id,
              prizeName: caught.name,
            });
          } else {
            events.push({
              type: "miss",
              intensity: 0.2,
              x: ring.x,
              y: ring.y,
              z: ring.z,
            });
          }
          break;
        }
      } else {
        ring.restTimer = 0;
      }
    }

    // 记录飞行拖尾点
    if (ring.state === "flying") {
      ring.trail.push({ x: ring.x, y: ring.y, z: ring.z });
      if (ring.trail.length > 14) ring.trail.shift();
    }

    return events;
  }

  function emitEvent(events, ring, type, intensity) {
    if (ring.lastHitCooldown > 0 && type === "bounce") return;
    if (type === "bounce") ring.lastHitCooldown = 0.045;
    events.push({ type: type, intensity: intensity, x: ring.x, y: ring.y, z: ring.z });
  }

  function nudgePrize(prize, ix, iz) {
    prize.wobbleVx = clamp((prize.wobbleVx || 0) + ix * 9.5, -5, 5);
    prize.wobbleVz = clamp((prize.wobbleVz || 0) + iz * 9.5, -5, 5);
  }

  /**
   * 推进所有奖品的弹簧晃动效果（被圈砸中或套中时自然摇晃回正）。
   */
  function stepPrizes(prizes, dt) {
    var h = clamp(dt, 0.001, 0.05);
    var stiffness = 92;
    var damping = 7.2;
    for (var i = 0; i < prizes.length; i++) {
      var p = prizes[i];
      if (!p.wobbleX && !p.wobbleZ && !p.wobbleVx && !p.wobbleVz && !p.highlight) continue;
      p.wobbleVx += (-stiffness * p.wobbleX - damping * p.wobbleVx) * h;
      p.wobbleVz += (-stiffness * p.wobbleZ - damping * p.wobbleVz) * h;
      p.wobbleX += p.wobbleVx * h;
      p.wobbleZ += p.wobbleVz * h;
      if (Math.abs(p.wobbleX) < 0.002 && Math.abs(p.wobbleVx) < 0.01) { p.wobbleX = 0; p.wobbleVx = 0; }
      if (Math.abs(p.wobbleZ) < 0.002 && Math.abs(p.wobbleVz) < 0.01) { p.wobbleZ = 0; p.wobbleVz = 0; }
      if (p.highlight > 0) p.highlight = Math.max(0, p.highlight - h * 1.4);
    }
  }

  /**
   * 严格验证圈是否真正套在奖品柱上：
   * 必须曾经从顶部进入过该奖品（encirclingPrizeId === prize.id），且落地静止后圆心仍在允许半径内。
   */
  function verifyCatch(ring, prizes) {
    if (!ring.encirclingPrizeId) return null;
    for (var i = 0; i < prizes.length; i++) {
      var p = prizes[i];
      if (p.id !== ring.encirclingPrizeId || p.won) continue;
      var dist = Math.hypot(ring.x - p.x, ring.z - p.z);
      var maxDist = ring.innerRadius * ring.hitForgiveness - p.postRadius + 1.1;
      if (dist <= maxDist && ring.y <= 3.6) return p;
    }
    return null;
  }

  root.RingTossPhysics = {
    GRAVITY: GRAVITY,
    LAUNCH_ORIGIN: LAUNCH_ORIGIN,
    RING_TUBE_RADIUS: RING_TUBE_RADIUS,
    RING_COLORS: RING_COLORS,
    computeLaunchFromSwipe: computeLaunchFromSwipe,
    previewLaunchFromDrag: previewLaunchFromDrag,
    createRing: createRing,
    computeTrajectoryPreview: computeTrajectoryPreview,
    stepRing: stepRing,
    stepPrizes: stepPrizes,
    verifyCatch: verifyCatch,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
