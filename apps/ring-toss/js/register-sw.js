/*
 * 注册离线缓存（独立文件，符合平台严格 CSP）。
 */
(function () {
  "use strict";
  if (!("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol)) return;
  if (location.pathname.indexOf("/share/") === 0) return;
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  });
})();
