/*
 * 心愿挑战岛 —— 拍照 / 选图后先在手机上压小再上传
 * 手机原图动辄 4~8MB，压到长边 1440、JPEG 0.85 一般 150~400KB，
 * 上传快、服务端 上也省地方；打卡照片不需要打印级清晰度。
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  var MAX_EDGE = 1440;
  var QUALITY = 0.85;
  var MAX_INPUT = 25 * 1024 * 1024;

  function unsupported(message) {
    var error = new Error(message);
    error.code = "PHOTO_INVALID";
    return error;
  }

  /** 读成 data URL：产物页的 CSP 只允许 img-src 'self' data:，不能用 blob:。 */
  function dataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(unsupported(_t("这张照片读不出来，换一张试试"))); };
      reader.readAsDataURL(blob);
    });
  }

  function loadImage(file) {
    return dataUrl(file).then(function (url) {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () { resolve(img); };
        img.onerror = function () { reject(unsupported(_t("这张照片读不出来，换一张试试"))); };
        img.src = url;
      });
    });
  }

  async function compress(file) {
    if (!file) throw unsupported(_t("没有选到照片"));
    if (file.size > MAX_INPUT) throw unsupported(_t("照片太大了（最大 25MB）"));
    if (file.type && file.type.indexOf("image/") !== 0) throw unsupported(_t("只能选照片哦"));

    var bitmap = null;
    var width = 0;
    var height = 0;
    if (root.createImageBitmap) {
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
        width = bitmap.width;
        height = bitmap.height;
      } catch (_) {
        bitmap = null;
      }
    }
    if (!bitmap) {
      var img = await loadImage(file);
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      var scale = Math.min(1, MAX_EDGE / Math.max(width, height));
      var canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      var c2d = canvas.getContext("2d");
      c2d.fillStyle = "#ffffff";
      c2d.fillRect(0, 0, canvas.width, canvas.height);
      c2d.drawImage(img, 0, 0, canvas.width, canvas.height);
      var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", QUALITY); });
      if (!blob) throw unsupported(_t("照片处理失败，换一张试试"));
      return { blob: blob, width: canvas.width, height: canvas.height };
    }

    var ratio = Math.min(1, MAX_EDGE / Math.max(width, height));
    var w = Math.max(1, Math.round(width * ratio));
    var h = Math.max(1, Math.round(height * ratio));
    var out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    var ctx = out.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    if (bitmap.close) bitmap.close();
    var result = await new Promise(function (resolve) { out.toBlob(resolve, "image/jpeg", QUALITY); });
    if (!result) throw unsupported(_t("照片处理失败，换一张试试"));
    return { blob: result, width: w, height: h };
  }

  root.ChallengePhoto = { compress: compress, dataUrl: dataUrl };
})(typeof window !== "undefined" ? window : globalThis);
