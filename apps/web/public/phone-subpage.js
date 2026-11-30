"use strict";
/*
 * 手机上的「二级页」判定：底栏收不收、右上角出不出统一关闭胶囊，都只认这一个结论。
 *
 * 两种情况算二级页：
 *   · 应用内部又往下走了一层（地址不变，模块用 body.dataset.appSubpage 声明自己是哪个 view 的子页，
 *     例如开源发布的「四步向导」和某次发布详情）；
 *   · 地址比一级页多一段，而且这一层是真正的页面（通讯录的联系人详情、记忆的架构页 / 话题页 …）。
 *
 * 不在这里判的：产物（小游戏沉浸全屏、应用类产物仍然是一级页、评测页）和会话（列表 / 详情 / 新建）
 * 在自己那套层级里判，见 runtime.js 的 rtSyncChrome / session-drawer.js。
 */
(function () {
  if (window.piPhoneSubpage) return;
  /** 地址有几段：#/a/b/c → 3，#/a → 1，空地址 → 0 */
  const depth = (hash) => String(hash || "").replace(/^#\/?/, "").split("?")[0].split("/").filter(Boolean).length;
  /** 段数大于 1 的时候确实是「页面」的那几个应用；其余应用的深地址另有处理（产物 / 会话） */
  const views = ["communications", "notes", "memory", "resources", "ledger", "position-guard", "web-x"];

  function resolve({ hash = "", view = "", declared = "", phone = false } = {}) {
    if (!phone) return false;
    // 声明带 view 名字：离开这个应用后旧声明不算数
    if (declared && declared === view) return true;
    return depth(hash) > 1 && views.includes(view);
  }

  window.piPhoneSubpage = { resolve, depth, views: views.slice() };
})();
