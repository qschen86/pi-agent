/*
 * 心愿挑战岛 —— 服务端接口
 * ------------------------------------------------------------------
 * 控制台里打开：/api/challenge/*
 * 分享链接打开：/share/<分享 id>/challenge/*（同一个接口，凭分享 cookie 授权）
 * 产物库试玩：/samples/challenge-island/api/*（同一套接口，背后是一份虚构账本，每次打开都重置）
 * 本机静态调试（npm run game 之类）没有后端时，调用会失败，页面会自动转入
 * 「先记在本机、联网后补交」的模式，不影响继续玩。
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  function detectBase() {
    if (location.pathname.indexOf("/samples/challenge-island/") === 0) return "/samples/challenge-island/api";
    var match = location.pathname.match(/^\/share\/([A-Za-z0-9_-]{20,40})\//);
    return match ? "/share/" + match[1] + "/challenge" : "/api/challenge";
  }

  var base = detectBase();

  function ApiError(message, code, status) {
    this.name = "ApiError";
    this.message = message || _t("网络好像断了");
    this.code = code || "NETWORK";
    this.status = status || 0;
  }
  ApiError.prototype = Object.create(Error.prototype);

  async function request(path, options) {
    options = options || {};
    var response;
    try {
      response = await fetch(base + path, {
        method: options.method || "GET",
        headers: options.headers || {},
        body: options.body,
        credentials: "same-origin",
        cache: "no-store"
      });
    } catch (error) {
      throw new ApiError(_t("连不上服务端"), "OFFLINE", 0);
    }
    var text = await response.text();
    var data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    if (!response.ok) {
      throw new ApiError((data && data.error && _t(data.error)) || _t("同步失败（{status}）", { status: response.status }), (data && data.code) || "HTTP_" + response.status, response.status);
    }
    return data;
  }

  function getState() {
    return request("/state", { method: "GET" });
  }

  function postOps(ops) {
    return request("/ops", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ops: ops })
    });
  }

  async function uploadPhoto(id, blob, childId) {
    var url = "/photos?id=" + encodeURIComponent(id) + "&child=" + encodeURIComponent(childId);
    var response;
    try {
      response = await fetch(base + url, {
        method: "POST",
        headers: { "content-type": blob.type || "image/jpeg" },
        body: blob,
        credentials: "same-origin",
        cache: "no-store"
      });
    } catch (error) {
      throw new ApiError(_t("照片没传上去"), "OFFLINE", 0);
    }
    if (!response.ok) {
      var data = null;
      try { data = await response.json(); } catch (_) { data = null; }
      throw new ApiError((data && data.error && _t(data.error)) || _t("照片没传上去"), (data && data.code) || "PHOTO", response.status);
    }
    return response.json();
  }

  function photoUrl(id) {
    return base + "/photos/" + encodeURIComponent(id);
  }

  /** 纪念卡小诗：只发心愿文字与相框主题，不发照片。离线时调用会抛错，由页面退回本机模板。 */
  function poem(payload) {
    return request("/poem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
  }

  /** 按名字现配一个图标 emoji：只发名字与类别，不 发昵称、星星与照片。离线时调用会抛错，由页面退回本机关键词表。 */
  function icon(payload) {
    return request("/icon", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
  }

  root.ChallengeApi = {
    base: base,
    isShare: base.indexOf("/share/") === 0,
    getState: getState,
    postOps: postOps,
    uploadPhoto: uploadPhoto,
    photoUrl: photoUrl,
    poem: poem,
    icon: icon,
    ApiError: ApiError
  };
})(typeof window !== "undefined" ? window : globalThis);
