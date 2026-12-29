// 合己画布操作层。组件只管理行为与材质，内容和业务动作由调用方提供。
(() => {
  "use strict";
  function resolveLevel(request, { solid, reduced, weak, frost, failed }) {
    if (solid || weak || request === 0) return 0;
    if (request === 2 && !reduced && !failed) return 2;
    return frost ? 1 : 0;
  }

  function metrics(intervals) {
    if (!intervals.length) return null;
    const numeric = (a, b) => a - b;
    const sorted = intervals.toSorted ? intervals.toSorted(numeric) : Array.of(...intervals).sort(numeric);
    return {
      fps: (1000 * sorted.length) / sorted.reduce((a, b) => a + b, 0),
      p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
      slow: sorted.filter((ms) => ms > 1000 / 30).length,
    };
  }

  // 只计连续绘制的间隔。连续绘制中至少一半慢帧才降一级，空闲、切后台和手动测速不参与。
  function frameGuard() {
    let count = 0,
      slow = 0;
    return (ms) => {
      if (!(ms > 0) || ms > 500) {
        count = slow = 0;
        return false;
      }
      if (ms > 1000 / 30) slow++;
      if (++count < 24) return false;
      const lower = slow >= 12;
      count = slow = 0;
      return lower;
    };
  }

  function createStage(root, { draw, changed = () => {}, initial = 1 }) {
    const events = new AbortController(),
      options = { signal: events.signal };
    const solid = matchMedia(
      "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
    );
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const weak = navigator.deviceMemory <= 2 || navigator.hardwareConcurrency <= 2;
    const frost =
      CSS.supports("backdrop-filter", "blur(2px)") || CSS.supports("-webkit-backdrop-filter", "blur(2px)");
    let failed = false,
      requested = initial,
      cap = 2,
      level,
      overlay,
      raf = 0,
      until = 0,
      last = 0,
      testing = false;
    const slow = frameGuard();
    let stopped;
    function interrupt() {
      stopped?.abort();
    }
    function lost() {
      failed = true;
      choose(requested, "renderer");
    }
    function choose(n, reason = "manual") {
      if (reason === "manual") cap = 2;
      requested = n;
      const actual = resolveLevel(testing ? n : Math.min(n, cap), {
        solid: solid.matches,
        reduced: reduced.matches,
        weak,
        frost,
        failed,
      });
      if (actual === 2 && !overlay) {
        try {
          overlay = window.piLiquidGlass?.openOverlay(root, lost);
        } catch {
          overlay = null;
        }
        if (!overlay) {
          lost();
          return level;
        }
      }
      if (actual !== 2 && overlay) {
        overlay.close();
        overlay = null;
      }
      root.dataset.glassLevel = String(actual);
      level = actual;
      last = 0;
      slow(0);
      changed(level, n, reason);
      sync();
      return level;
    }
    function paint() {
      if (document.hidden || events.signal.aborted) return;
      const scene = draw();
      if (overlay) {
        try {
          if (!overlay.paint(scene)) lost();
        } catch {
          lost();
        }
      }
    }
    function frame(t) {
      raf = 0;
      if (document.hidden) return;
      if (!testing && level > 0 && slow(last ? t - last : 0)) {
        cap = level - 1;
        choose(requested, "slow");
      }
      paint();
      if (t < until && level === 2) sync();
      last = t;
      // 空闲时不持续采样，下一帧只判断是否还有绘制请求。
      if (!raf && !testing && level > 0)
        requestAnimationFrame(() => {
          if (!raf) {
            last = 0;
            slow(0);
          }
        });
    }
    function sync(ms = 0) {
      if (testing || document.hidden || events.signal.aborted) return;
      if (ms > 0 && !reduced.matches) until = Math.max(until, performance.now() + ms);
      if (!raf) raf = requestAnimationFrame(frame);
    }
    function cancel() {
      cancelAnimationFrame(raf);
      raf = until = last = 0;
      slow(0);
    }
    function preference() {
      interrupt();
      choose(requested, "preference");
    }
    for (const mq of [solid, reduced]) mq.addEventListener("change", preference, options);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        interrupt();
        cancel();
      } else sync();
    }, options);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => sync(), options);
    for (const event of [
      "transitionrun",
      "transitionend",
      "transitioncancel",
      "pointerdown",
      "pointerup",
      "pointercancel",
    ])
      root.addEventListener(
        event,
        () => {
          if (level === 2) sync(event === "transitionrun" ? 500 : 0);
        },
        options,
      );
    const theme = new MutationObserver(() => sync());
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const resize = new ResizeObserver(() => sync());
    resize.observe(root);
    choose(initial, "init");
    return {
      sync,
      choose,
      get level() {
        return level;
      },
      get requested() {
        return requested;
      },
      async measure({ signal: external, move, reset }) {
        if (testing || reduced.matches || document.hidden) return [];
        const previous = requested,
          results = [];
        stopped = new AbortController();
        const signal = stopped.signal;
        if (external.aborted) interrupt();
        external.addEventListener("abort", interrupt, {once:true});
        testing = true;
        cancel();
        const tick = () => new Promise((resolve) => requestAnimationFrame(resolve));
        try {
          for (let n = 0; n < 3 && !signal.aborted; n++) {
            move(0);
            if (choose(n, "test") !== n) {
              results.push(null);
              continue;
            }
            const warm = await tick();
            let t = warm;
            while (!signal.aborted && t - warm < 550) {
              paint();
              t = await tick();
            }
            const start = t,
              intervals = [];
            while (!signal.aborted && t - start < 2000 && level === n) {
              move(Math.sin((Math.PI * (t - start)) / 1000));
              paint();
              const next = await tick();
              if (next > t) intervals.push(next - t);
              t = next;
            }
            results.push(!signal.aborted && level === n ? metrics(intervals) : null);
          }
          return signal.aborted ? [] : results;
        } finally {
          external.removeEventListener("abort", interrupt);
          stopped = null;
          testing = false;
          reset();
          if (!events.signal.aborted) choose(previous, "restore");
        }
      },
      destroy() {
        interrupt();
        cancel();
        events.abort();
        theme.disconnect();
        resize.disconnect();
        overlay?.close();
        overlay = null;
        delete root.dataset.glassLevel;
      },
    };
  }

  function bindButtons(group, act, select, signal) {
    const buttons = [...group.querySelectorAll("button")];
    function update(index) {
      if (select) {
        buttons.forEach((btn, i) => btn.setAttribute("aria-pressed", String(i === index)));
        group.style.setProperty("--glass-index", String(index));
        group.style.setProperty("--glass-count", String(buttons.length));
      }
    }
    buttons.forEach((btn, i) => {
      btn.addEventListener(
        "click",
        () => {
          update(i);
          act(i);
        },
        { signal },
      );
      btn.addEventListener(
        "keydown",
        (e) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
          e.preventDefault();
          const step = e.key === "ArrowLeft" || e.key === "End" ? -1 : 1;
          let j = e.key === "Home" ? -1 : e.key === "End" ? buttons.length : i;
          for (let k = 0; k < buttons.length; k++) {
            j = (j + step + buttons.length) % buttons.length;
            if (!buttons[j].disabled) {
              buttons[j].focus();
              if (select) buttons[j].click();
              break;
            }
          }
        },
        { signal },
      );
    });
    if (select)
      update(
        Math.max(
          0,
          buttons.findIndex((b) => b.getAttribute("aria-pressed") === "true"),
        ),
      );
    return update;
  }

  function GlassTabs(group, select, signal) {
    return bindButtons(group, select, true, signal);
  }
  function GlassButtonGroup(group, act, signal) {
    return bindButtons(group, act, false, signal);
  }
  function GlassActionButton(button, { run, busyText, error, signal }) {
    const caption = button.querySelector("b"),
      idle = caption.textContent,
      icon = button.querySelector("i");
    button.addEventListener(
      "click",
      async () => {
        if (button.disabled) return;
        button.disabled = true;
        button.setAttribute("aria-busy", "true");
        icon.toggleAttribute("data-glass-skip", true);
        caption.textContent = busyText;
        try {
          await run((text) => {
            caption.textContent = text;
          });
        } catch (e) {
          error(e);
        } finally {
          button.disabled = false;
          button.removeAttribute("aria-busy");
          caption.textContent = idle;
          icon.removeAttribute("data-glass-skip");
        }
      },
      { signal },
    );
  }

  function drag(el, move, end, signal) {
    let start;
    el.addEventListener(
      "pointerdown",
      (e) => {
        if (!e.isPrimary || e.button !== 0) return;
        el.setPointerCapture(e.pointerId);
        start = { x: e.clientX, y: e.clientY, id: e.pointerId };
      },
      { signal },
    );
    el.addEventListener(
      "pointermove",
      (e) => {
        if (start?.id !== e.pointerId) return;
        const x = e.clientX - start.x,
          y = e.clientY - start.y;
        if (Math.hypot(x, y) > 4 || start.dragging) {
          move(start, x, y);
          start.dragging = true;
        }
      },
      { signal },
    );
    el.addEventListener(
      "lostpointercapture",
      (e) => {
        if (start?.id === e.pointerId) {
          if (start.dragging) end?.();
          start = null;
        }
      },
      { signal },
    );
  }

  function SmartOrb(box, { read, apply, sync, signal }) {
    const orb = box.querySelector("button"),
      field = box.querySelector("input"),
      submit = box.querySelector("button[type=submit]");
    let suppress = false,
      timer;
    function dock() {
      for (const key of ["top", "left", "bottom", "right", "transform"]) box.style[key] = "";
      sync();
    }
    function edit(open) {
      dock();
      box.classList.toggle("open", open);
      box.toggleAttribute("data-glass-skip", open);
      orb.setAttribute("aria-expanded", String(open));
      field.hidden = submit.hidden = !open;
      if (open) {
        field.value = read();
        field.focus();
        field.select();
      } else orb.focus({ preventScroll: true });
      sync(500);
    }
    drag(
      orb,
      (start, x, y) => {
        if (!field.hidden || orb.disabled) return;
        const parent = box.offsetParent;
        if (!start.dragging) {
          start.l = box.offsetLeft;
          start.t = box.offsetTop;
        }
        box.style.right = box.style.bottom = "auto";
        box.style.left = Math.max(8, Math.min(parent.clientWidth - box.offsetWidth - 8, start.l + x)) + "px";
        box.style.top =
          Math.max(80, Math.min(parent.clientHeight - box.offsetHeight - 124, start.t + y)) + "px";
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
          const a = Math.atan2(y, x);
          box.style.transform = "rotate(" + a + "rad) scale(1.1,.92) rotate(" + -a + "rad)";
        }
        sync();
      },
      () => {
        suppress = true;
        setTimeout(() => (suppress = false), 150);
        box.style.transform = "";
        sync(500);
      },
      signal,
    );
    function done() {
      box.classList.remove("working");
      box.classList.add("done");
      clearTimeout(timer);
      timer = setTimeout(() => box.classList.remove("done"), 820);
    }
    function commit() {
      if (!field.value.trim()) {
        field.focus();
        return false;
      }
      apply(field.value.trim());
      edit(false);
      done();
      return true;
    }
    orb.addEventListener(
      "click",
      (e) => {
        if (!suppress || !e.detail) edit(field.hidden);
      },
      { signal },
    );
    box.addEventListener(
      "submit",
      (e) => {
        e.preventDefault();
        commit();
      },
      { signal },
    );
    box.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape" && !field.hidden && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          edit(false);
        }
      },
      { signal },
    );
    return {
      dock,
      done,
      commit: () => field.hidden || commit(),
      working(on) {
        orb.disabled = on;
        box.classList.toggle("working", on);
      },
    };
  }
  window.HejiGlass = {
    GlassTabs,
    GlassButtonGroup,
    GlassActionButton,
    SmartOrb,
    createStage,
    drag,
    resolveLevel,
    metrics,
    frameGuard,
  };
})();
