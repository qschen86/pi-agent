(() => {
  "use strict";

  const key = "pi-agent:phone-orb-position:v1";
  const phone = matchMedia("(max-width: 760px)");
  const root = document.documentElement;
  const threshold = 8;
  const clampUnit = value => Math.min(1, Math.max(0, value));
  let position;

  function apply(saved) {
    position = saved;
    root.dataset.phoneOrbSide = saved.side;
    root.style.setProperty("--phone-orb-y", `${saved.y * 100}%`);
  }
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if ((saved?.side === "left" || saved?.side === "right") && Number.isFinite(saved.y)) {
      apply({ side: saved.side, y: clampUnit(saved.y) });
    }
  } catch { /* 无存储权限时仍可在本页调整 */ }

  function bind(orb, { keepHold, cancelHold } = {}) {
    orb.classList.add("pi-orb-movable");
    orb.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight ArrowUp ArrowDown");
    orb.setAttribute("data-no-app-swipe", "");
    let stop = null;
    let suppressClick = false;

    function preview(x, y) {
      orb.style.setProperty("--phone-orb-drag-x", `${x}px`);
      orb.style.setProperty("--phone-orb-drag-y", `${y}px`);
      orb.classList.add("pi-orb-moving");
    }
    function clearPreview() {
      orb.classList.remove("pi-orb-moving");
      orb.style.removeProperty("--phone-orb-drag-x");
      orb.style.removeProperty("--phone-orb-drag-y");
    }
    function dock(side) {
      // 取 CSS 约束后的坐标。用屏幕高度比例保留跨页和旋转后的落点。
      const y = clampUnit(orb.getBoundingClientRect().top / root.clientHeight);
      const saved = { side, y };
      apply(saved);
      clearPreview();
      try { localStorage.setItem(key, JSON.stringify(saved)); } catch { /* 当前页面仍记住位置 */ }
      if (typeof announce === "function") announce(side === "left" ? _t("智能球已停靠左侧") : _t("智能球已停靠右侧"));
    }

    orb.addEventListener("pointerdown", event => {
      if (!phone.matches || event.button !== 0 || window.piOtherTouchDown?.(event)) return;
      stop?.();
      suppressClick = false;
      const start = orb.getBoundingClientRect();
      const { pointerId, clientX, clientY } = event;
      const listeners = new AbortController();
      const options = { capture: true, signal: listeners.signal };
      let dragging = false;

      const end = () => {
        listeners.abort();
        clearPreview();
        if (orb.hasPointerCapture(pointerId)) orb.releasePointerCapture(pointerId);
        stop = null;
      };
      stop = end;
      function move(next) {
        if (next.pointerId !== pointerId) return;
        if (!orb.isConnected || orb.hidden || !phone.matches || window.piOtherTouchDown?.(next)) {
          end();
          return;
        }
        const dx = next.clientX - clientX;
        const dy = next.clientY - clientY;
        if (!dragging) {
          if (Math.hypot(dx, dy) < threshold) return;
          if (keepHold?.(dx, dy)) {
            // 长按上滑由会话列表接管，保留其就绪反馈和松手操作。
            listeners.abort();
            stop = null;
            return;
          }
          cancelHold?.();
          dragging = suppressClick = true;
          orb.setPointerCapture(pointerId);
        }
        preview(start.left + dx, start.top + dy);
      }
      window.addEventListener("pointermove", move, options);
      window.addEventListener("pointerup", next => {
        if (next.pointerId !== pointerId) return;
        if (dragging) {
          move(next);
          if (!stop) return;
          const side = start.left + start.width / 2 + next.clientX - clientX < root.clientWidth / 2 ? "left" : "right";
          dock(side);
        }
        end();
      }, options);
      const cancel = next => { if (next.pointerId === pointerId) end(); };
      window.addEventListener("pointercancel", cancel, options);
      orb.addEventListener("lostpointercapture", next => { if (next.target === orb) cancel(next); }, options);
      window.addEventListener("blur", end, options);
      phone.addEventListener("change", end, options);
    });

    orb.addEventListener("click", event => {
      if (!suppressClick || event.detail === 0) return;
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    orb.addEventListener("keydown", event => {
      if (!phone.matches || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || stop) return;
      event.preventDefault();
      const rect = orb.getBoundingClientRect();
      const side = event.key === "ArrowLeft" ? "left" : event.key === "ArrowRight" ? "right" : position?.side || "right";
      const dy = event.key === "ArrowUp" ? -24 : event.key === "ArrowDown" ? 24 : 0;
      preview(rect.left, rect.top + dy);
      dock(side);
    });
  }

  window.piPhoneOrbPosition = { bind };
})();
