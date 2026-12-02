"use strict";
/*
 * 手机上的「统一关闭胶囊」：任何应用进到二级页（没有底栏）之后，右上角固定一颗 ✕ 胶囊。
 *
 * 语义与位置全平台一致，视觉随主题（玻璃胶囊，和底部导航 / 弹层同一套质感）：
 *   · 只有二级页出现：一级页有底栏，不需要它；智力球自己的会话层用下拉离开，也不出现。
 *   · 关闭 = 逐级退一步（回到该应用的一级页 / 上一层），和返回按钮的去向一致，
 *     所以优先复用页头已有的返回入口（.settings-back / .stats-back / .rt-back），
 *     没有返回入口时按地址退一段（#/settings/selfheal/board → #/settings/selfheal → #/settings）。
 *   · 小游戏 / 评测这类沉浸式产物有自己的胶囊（iframe 里的 js/capsule.js），父页不再叠一颗。
 *   · 浮层、弹窗、看图之上不抢点击：跟着页面走，点它照样关闭当前二级页。
 */
(function () {
  if (window.piCloseCapsule) return;
  const phone = window.matchMedia("(max-width: 760px)");
  const DEEP = { settings: "#/settings", stats: "#/stats", memory: "#/memory", notes: "#/notes", artifacts: "#/artifacts", rt: "#/rt" };
  const HOME_VIEWS = ["artifacts", "notes", "ledger", "position-guard", "communications", "web-x", "resources", "memory", "open-source-release", "rt"];

  const capsule = document.createElement("button");
  capsule.type = "button";
  capsule.className = "pi-close-capsule";
  capsule.id = "pi-close-capsule";
  capsule.hidden = true;
  capsule.setAttribute("aria-label", "关闭");
  capsule.title = "关闭";
  capsule.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6.4 6.4l11.2 11.2M17.6 6.4L6.4 17.6"/></svg>';
  document.body.append(capsule);

  /** 二级页：手机上主应用的二级及更深页面（不含会话列表/详情/新建、不含小程序——小程序自带右上角圆点胶囊） */
  function secondary() {
    if (!phone.matches) return false;
    const b = document.body.classList;
    if (b.contains("rt-phone-list") || b.contains("rt-phone-detail") || b.contains("rt-phone-new")) return false;
    if (b.contains("miniapp-active") || window.piRouter?.isMiniAppHash?.(location.hash)) return false;
    if (document.querySelector(".artifact-player--immersive")) return false;
    return b.contains("primary-phone-subpage") || b.contains("settings-mode") || b.contains("stats-mode");
  }

  /** 页头已有的返回入口（去向就是「上一层」）：链接直接取 href，按钮就点它 */
  function backAnchor() {
    return document.querySelector(
      "#rt-mobile-header :is(.settings-back, .stats-back, .rt-back)[href], " +
      "#main :is(.settings-back, .stats-back, .rt-back)[href], " +
      "#main .page-navigation-head a[href][aria-label*='返回']"
    );
  }

  /** 有些二级页的返回是按钮不是链接（开源发布向导的「返回列表」、通讯录的「返回联系人」） */
  function backButton() {
    const labelled = document.querySelector("#main .page-navigation-head button[aria-label*='返回'], #rt-mobile-header button[aria-label*='返回']");
    if (labelled) return labelled;
    return [...document.querySelectorAll("#main button")].find((node) => /^返回/.test((node.textContent || "").trim())) || null;
  }

  function parentHash(hash) {
    const view = (hash.match(/^#\/([a-z][a-z0-9-]*)(?:\/|$)/) || [])[1];
    if (!view) return null;
    const rest = hash.slice(view.length + 2).replace(/^\//, "").split(/[/?]/).filter(Boolean);
    if (rest.length) {
      const oneUp = `#/${view}/${rest.slice(0, -1).join("/")}`.replace(/\/$/, "");
      if (oneUp !== hash) return oneUp;
    }
    return DEEP[view] || (HOME_VIEWS.includes(view) ? `#/${view}` : null);
  }

  function closeTarget() {
    const anchor = backAnchor();
    const href = anchor?.getAttribute("href");
    if (href && href.startsWith("#/")) return href;
    return parentHash(location.hash) || "#/artifacts";
  }

  function sync() {
    const show = secondary();
    capsule.hidden = !show;
    document.body.classList.toggle("has-close-capsule", show);
    if (show) capsule.setAttribute("data-target", closeTarget());
  }

  capsule.addEventListener("click", () => {
    const button = backButton();
    if (button) { button.click(); return; }
    const target = closeTarget();
    if (window.piRouter?.back) {
      window.piRouter.back(target);
      return;
    }
    if (location.hash === target) history.back();
    else location.hash = target;
  });

  window.addEventListener("hashchange", () => requestAnimationFrame(sync));
  phone.addEventListener?.("change", sync);
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  new MutationObserver(sync).observe(document.getElementById("main") || document.body, { childList: true, subtree: false });
  sync();
  window.piCloseCapsule = { sync, target: closeTarget, visible: () => !capsule.hidden, node: capsule };
})();
