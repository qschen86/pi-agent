/*
 * 注册离线缓存。file:// 下浏览器不支持 Service Worker，直接跳过。
 * 单独成文件：平台 CSP 只允许同源脚本，内联脚本不会执行。
 */
(function () {
  "use strict";
  if (!("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol)) return;
  // 分享链接（/share/<id>/）不做离线缓存：分享人撤销后必须立刻打不开
  if (location.pathname.indexOf("/share/") === 0) return;
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  });
})();
