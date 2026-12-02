"use strict";
/*
 * 兼容层：原先按 MRU 在底部应用之间乱跳的返回逻辑已由 router-stack.js 统一接管。
 * 现在主应用主页固定为会话列表（#/rt），任何地方的系统返回都按真实路径原路回退，
 * 直到对应应用主页（小程序主页再按返回则挂起回到发起入口），不再跨应用串台。
 */
(function () {
  if (window.piAppBack) return;
  window.piAppBack = {
    recent: () => [],
    previous: () => null,
    go: () => {
      window.piRouter?.back?.();
      return null;
    },
    homeView: (hash = location.hash) => {
      const info = window.piRouter?.classify?.(hash);
      return info?.isHome ? info.id : null;
    },
  };
})();
