/*
 * 心愿挑战岛 —— 本机存档 + 同步队列
 * ------------------------------------------------------------------
 * 页面先写本机（localStorage + IndexedDB 存待上传照片），再把操作按顺序交给服务端。
 * 断网 / 服务端重启时照常打卡、兑换，联网后自动补交；每个操作带固定 id，
 * 重复提交只会生效一次，所以多试几次也不会多记一次。
 */
/* 多语言：js/i18n.js 没加载时（单独引用 / 单元测试）原样显示中文 */
var _t = typeof _t === "function" ? _t : function (s, p) { return String(s).replace(/\{(\w+)\}/g, function (a, k) { return p && k in p ? String(p[k]) : a; }); };
var _th = typeof _th === "function" ? _th : _t;
(function (root) {
  "use strict";

  var Core = root.ChallengeCore;
  var Api = root.ChallengeApi;
  var KEY_STATE = "wci.state.v1";
  var KEY_OPS = "wci.ops.v1";
  var KEY_PHOTOS = "wci.photos.v1";
  var KEY_PREFS = "wci.prefs.v1";
  var KEY_ONBOARDED = "wci.onboarded.v1";

  var state = readJson(KEY_STATE, null);
  if (!state || !Array.isArray(state.children)) state = Core.emptyState();
  if (!Array.isArray(state.penalties)) state.penalties = [];
  if (!Array.isArray(state.penaltyLogs)) state.penaltyLogs = [];
  var ops = readJson(KEY_OPS, []);
  if (!Array.isArray(ops)) ops = [];
  var pendingPhotos = readJson(KEY_PHOTOS, []);
  if (!Array.isArray(pendingPhotos)) pendingPhotos = [];
  var prefs = readJson(KEY_PREFS, {});
  if (!prefs || typeof prefs !== "object") prefs = {};
  if (prefs.sound === undefined) prefs.sound = true;
  if (!prefs.childId) prefs.childId = null;
  if (prefs.fontRandom === undefined) prefs.fontRandom = true;
  if (!Array.isArray(prefs.fontPool)) prefs.fontPool = null;

  var listeners = [];
  var syncing = false;
  var status = "idle"; // idle | syncing | ok | offline | error
  var lastError = null;
  var lastSyncAt = 0;
  var timer = null;
  var photoCache = {};
  var photoLoading = {};

  var DEFAULT_GOALS = [
    { title: _t("阅读 20 分钟"), emoji: "📖", period: "daily", points: 10, bonus: 5, target: 1, photoRequired: true },
    { title: _t("口算练习"), emoji: "✏️", period: "daily", points: 10, bonus: 5, target: 1, photoRequired: true },
    { title: _t("运动 20 分钟"), emoji: "🏃", period: "daily", points: 15, bonus: 5, target: 1, photoRequired: true },
    { title: _t("自己整理书包"), emoji: "🧹", period: "daily", points: 5, bonus: 5, target: 1, photoRequired: false },
    { title: _t("这周运动 3 次"), emoji: "🏊", period: "weekly", points: 15, bonus: 30, target: 3, photoRequired: true }
  ];

  var DEFAULT_GIFTS = [
    { name: _t("冰淇淋"), emoji: "🍦", cost: 40 },
    { name: _t("动画片 30 分钟"), emoji: "📺", cost: 60 },
    { name: _t("小玩偶"), emoji: "🧸", cost: 120 },
    { name: _t("新画笔"), emoji: "🎨", cost: 180 },
    { name: _t("公园骑车"), emoji: "🚲", cost: 220 },
    { name: _t("神秘礼物"), emoji: "🎁", cost: 500 }
  ];

  /** 扣分项：预设几条常见的，家长可以在「更多 → 惩罚任务」里改。 */
  var DEFAULT_PENALTIES = [
    { title: _t("乱丢玩具不收"), emoji: "🧸", points: 5, photoRequired: true },
    { title: _t("磨蹭不出门"), emoji: "⏰", points: 3, photoRequired: true },
    { title: _t("说话没礼貌"), emoji: "😤", points: 5, photoRequired: true },
    { title: _t("作业乱写不检查"), emoji: "✏️", points: 5, photoRequired: true }
  ];

  function readJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {
      /* 存储满了也不能挡住打卡：数据还在内存里，下一次同步会补上 */
    }
  }

  function persist() {
    writeJson(KEY_STATE, state);
    writeJson(KEY_OPS, ops);
    writeJson(KEY_PHOTOS, pendingPhotos);
    writeJson(KEY_PREFS, prefs);
  }

  function emit(reason) {
    listeners.forEach(function (fn) {
      try { fn(reason); } catch (_) { /* 单个订阅出错不影响其它 */ }
    });
  }

  function uid() {
    if (root.crypto && typeof root.crypto.randomUUID === "function") return root.crypto.randomUUID();
    var bytes = new Uint8Array(16);
    root.crypto.getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }

  function activeChild() {
    var children = Core.activeChildren(state);
    if (!children.length) return null;
    for (var i = 0; i < children.length; i += 1) if (children[i].id === prefs.childId) return children[i];
    return children[0];
  }

  function setActiveChild(id) {
    prefs.childId = id;
    persist();
    emit("child");
  }

  function setSound(on) {
    prefs.sound = !!on;
    persist();
    emit("prefs");
  }

  function soundOn() {
    return prefs.sound !== false;
  }

  /**
   * 纪念卡的古代字体偏好：random 控制打卡时是否随机，pool 是参与随机的字体 id。
   * pool 为 null 表示还没改过，由页面按「全部古代书法」展开。
   */
  function cardFontPrefs() {
    return {
      random: prefs.fontRandom !== false,
      pool: Array.isArray(prefs.fontPool) ? prefs.fontPool.slice() : null
    };
  }

  function setCardFontRandom(on) {
    prefs.fontRandom = !!on;
    persist();
    emit("prefs");
  }

  function setCardFontPool(ids) {
    prefs.fontPool = Array.isArray(ids) ? ids.slice() : null;
    persist();
    emit("prefs");
  }

  /**
   * 本机没有记录时，先问服务端：家里已经有小朋友了吗？
   * 有就返回 [{id,name,emoji,color,points}]，让页面先问「继续用谁」；连不上返回 null。
   */
  async function fetchRemoteChildren() {
    try {
      var snapshot = await Api.getState();
      var remote = snapshot && snapshot.state ? snapshot.state : Core.emptyState();
      return Core.activeChildren(remote).map(function (c) {
        return {
          id: c.id,
          name: c.name,
          emoji: c.emoji,
          color: c.color,
          points: Core.balanceOf(remote, c.id)
        };
      });
    } catch (_) {
      return null;
    }
  }

  /** 这台手机接上服务端已有的小朋友：不动任何记录，只把本机指向它，然后拉一次状态。 */
  function adopt(childId) {
    if (!childId) return { ok: false, message: _t("没有选小朋友") };
    prefs.childId = childId;
    prefs.skipAdopt = false;
    try { localStorage.setItem(KEY_ONBOARDED, "1"); } catch (_) { /* 隐私模式 */ }
    persist();
    emit("child");
    sync("adopt");
    return { ok: true };
  }

  /** 用户在「新建」分支明确选了新建：本机记住，下次进入不再先问。 */
  function declineAdopt() {
    prefs.skipAdopt = true;
    persist();
  }

  function skipAdopt() {
    return prefs.skipAdopt === true;
  }

  function needsOnboarding() {
    try {
      if (localStorage.getItem(KEY_ONBOARDED) === "1") return false;
    } catch (_) { /* 隐私模式下 localStorage 可能不可用 */ }
    return Core.activeChildren(state).length === 0;
  }

  function makeOp(type, fields) {
    var op = { id: uid(), type: type, at: new Date().toISOString() };
    Object.keys(fields || {}).forEach(function (key) { op[key] = fields[key]; });
    return op;
  }

  function dispatch(op) {
    var result = Core.applyOp(state, op, new Date());
    if (!result.ok) return result;
    ops.push(op);
    persist();
    emit("local");
    scheduleSync(400);
    return result;
  }

  function createFamily(input) {
    var op = makeOp("child.add", {
      name: String(input && input.name || _t("小勇士")).slice(0, 12),
      emoji: (input && input.emoji) || "🦄",
      color: (input && input.color) || "#6ec6ff"
    });
    var result = dispatch(op);
    if (!result.ok) return result;
    prefs.childId = op.id;
    DEFAULT_GOALS.forEach(function (goal) {
      dispatch(makeOp("goal.add", Object.assign({ childId: op.id }, goal)));
    });
    if (state.gifts.length === 0) {
      DEFAULT_GIFTS.forEach(function (gift) {
        dispatch(makeOp("gift.add", gift));
      });
    }
    if (state.penalties.length === 0) {
      DEFAULT_PENALTIES.forEach(function (penalty) {
        dispatch(makeOp("penalty.add", Object.assign({ childId: op.id }, penalty)));
      });
    }
    try { localStorage.setItem(KEY_ONBOARDED, "1"); } catch (_) { /* ignore */ }
    persist();
    emit("onboarded");
    return { ok: true, childId: op.id };
  }

  function addChild(input) {
    var op = makeOp("child.add", {
      name: String(input && input.name || _t("小朋友", { _ctx: "name" })).slice(0, 12),
      emoji: (input && input.emoji) || "🐯",
      color: (input && input.color) || "#ffc93c"
    });
    var result = dispatch(op);
    if (result.ok) setActiveChild(op.id);
    return result;
  }

  /**
   * 记一次打卡。moment 默认是此刻；补交时传那一天的同一时刻（见 Core.momentForDay）。
   * points 是这次实际拿到的星星（可以按这次的表现调），不传就用目标里设的默认值。
   */
  function addCheckin(goal, photoId, note, moment, points, actual) {
    var child = activeChild();
    if (!child) return { ok: false, code: "NO_CHILD", message: _t("先添加一位小朋友") };
    var when = moment instanceof Date && !Number.isNaN(moment.getTime()) ? moment : new Date();
    var backfill = Core.isBackfillDay(Core.dayKey(when), new Date());
    var earned = Math.round(Number(points));
    var op = makeOp("checkin.add", {
      childId: child.id,
      goalId: goal.id,
      at: when.toISOString(),
      ...(goal.scoring ? { score: points, actual: actual || undefined } : Number.isFinite(earned) && earned >= 1 ? { points: earned } : {}),
      ...(backfill ? { backfill: true } : {}),
      ...(photoId ? { photoId: photoId } : {}),
      ...(note ? { note: String(note).slice(0, 60) } : {})
    });
    return dispatch(op);
  }

  /** 兑换一件礼物：cost 是这次实际花掉的星星（默认用礼物标价，兑换时可以现场调）。 */
  function addRedemption(gift, note, cost) {
    var child = activeChild();
    if (!child) return { ok: false, code: "NO_CHILD", message: _t("先添加一位小朋友") };
    var spent = Math.round(Number(cost));
    return dispatch(makeOp("redemption.add", {
      childId: child.id,
      giftId: gift.id,
      ...(Number.isFinite(spent) && spent >= 1 ? { cost: spent } : {}),
      ...(note ? { note: String(note).slice(0, 60) } : {})
    }));
  }

  /** 记一次惩罚：扣掉这个惩罚任务设定的星星（可以扣成负数，先欠着，打卡再补回来）。
   *  photoId 是这次扣分的现场照片；任务要求拍照时不能省。 */
  function addPenaltyLog(penalty, note, photoId) {
    var child = activeChild();
    if (!child) return { ok: false, code: "NO_CHILD", message: _t("先添加一位小朋友") };
    return dispatch(makeOp("penaltyLog.add", {
      childId: child.id,
      penaltyId: penalty.id,
      ...(photoId ? { photoId: photoId } : {}),
      ...(note ? { note: String(note).slice(0, 60) } : {})
    }));
  }

  /* ---------------- IndexedDB：待上传照片 ---------------- */

  var dbPromise = null;
  var memoryPhotos = {};

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve) {
      if (!root.indexedDB) return resolve(null);
      var request;
      try { request = indexedDB.open("wci-photos", 1); } catch (_) { return resolve(null); }
      request.onupgradeneeded = function () {
        if (!request.result.objectStoreNames.contains("blobs")) request.result.createObjectStore("blobs");
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { resolve(null); };
    });
    return dbPromise;
  }

  async function savePhoto(id, blob) {
    memoryPhotos[id] = blob;
    var db = await openDb();
    if (!db) return;
    await new Promise(function (resolve) {
      try {
        var tx = db.transaction("blobs", "readwrite");
        tx.objectStore("blobs").put(blob, id);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
        tx.onabort = function () { resolve(); };
      } catch (_) { resolve(); }
    });
  }

  function loadPhoto(id) {
    if (memoryPhotos[id]) return Promise.resolve(memoryPhotos[id]);
    return openDb().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction("blobs", "readonly");
          var req = tx.objectStore("blobs").get(id);
          req.onsuccess = function () { resolve(req.result || null); };
          req.onerror = function () { resolve(null); };
        } catch (_) { resolve(null); }
      });
    });
  }

  function dropPhoto(id) {
    delete memoryPhotos[id];
    return openDb().then(function (db) {
      if (!db) return;
      try {
        var tx = db.transaction("blobs", "readwrite");
        tx.objectStore("blobs").delete(id);
      } catch (_) { /* ignore */ }
    });
  }

  function queuePhoto(blob, childId) {
    var id = uid();
    pendingPhotos.push({ id: id, childId: childId });
    persist();
    return savePhoto(id, blob).then(function () {
      emit("local");
      return id;
    });
  }

  function blobDataUrl(blob) {
    return new Promise(function (resolve) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { resolve(""); };
      reader.readAsDataURL(blob);
    });
  }

  function isPendingPhoto(id) {
    return pendingPhotos.some(function (p) { return p.id === id; });
  }

  /** 照片地址：还没上传的用本机 blob；已上传的用服务端地址。 */
  function photoUrl(id) {
    if (photoCache[id]) return Promise.resolve(photoCache[id]);
    if (photoLoading[id]) return photoLoading[id];
    if (isPendingPhoto(id)) {
      photoLoading[id] = loadPhoto(id).then(function (blob) {
        delete photoLoading[id];
        if (!blob) return "";
        return blobDataUrl(blob).then(function (url) {
          photoCache[id] = url;
          return url;
        });
      });
      return photoLoading[id];
    }
    return Promise.resolve(Api.photoUrl(id));
  }

  /* ---------------- 同步 ---------------- */

  function scheduleSync(delay) {
    if (timer) return;
    timer = setTimeout(function () {
      timer = null;
      sync("timer");
    }, delay || 1500);
  }

  function hasPending() {
    return ops.length > 0 || pendingPhotos.length > 0;
  }

  async function sync(reason) {
    if (syncing) return;
    if (!root.navigator.onLine) {
      if (status !== "offline") { status = "offline"; emit("status"); }
      return;
    }
    syncing = true;
    status = "syncing";
    emit("status");
    try {
      // 先把「小朋友 / 目标 / 礼物」这些实体补到服务端：离线第一次进入时，
      // 照片上传依赖小朋友已经存在，否则会一直传不上去。
      // 惩罚任务的定义也要先落地：扣分记录会引用它。
      var entityOps = ops.filter(function (op) { return /^(child|goal|gift|penalty)\./.test(op.type); });
      if (entityOps.length) {
        var created = await Api.postOps(entityOps.slice(0, 50));
        var doneEntities = {};
        entityOps.slice(0, 50).forEach(function (op) { doneEntities[op.id] = true; });
        ops = ops.filter(function (op) { return !doneEntities[op.id]; });
        var entityFailed = (created.results || []).filter(function (r) { return !r.ok; });
        if (entityFailed.length) lastError = { message: entityFailed[0].message, code: entityFailed[0].code };
        persist();
      }
      // 再传照片：打卡操作里引用的照片 id 必须先落到服务端。
      for (var i = 0; i < pendingPhotos.length; i += 1) {
        var pending = pendingPhotos[i];
        var blob = await loadPhoto(pending.id);
        if (!blob) {
          pendingPhotos.splice(i, 1);
          i -= 1;
          persist();
          continue;
        }
        await Api.uploadPhoto(pending.id, blob, pending.childId);
        pendingPhotos.splice(i, 1);
        i -= 1;
        persist();
        delete photoCache[pending.id];
        await dropPhoto(pending.id);
      }
      if (ops.length) {
        var batch = ops.slice(0, 50);
        var response = await Api.postOps(batch);
        var attempted = {};
        batch.forEach(function (op) { attempted[op.id] = true; });
        ops = ops.filter(function (op) { return !attempted[op.id]; });
        var failed = (response.results || []).filter(function (r) { return !r.ok; });
        lastError = failed.length ? { message: failed[0].message, code: failed[0].code } : null;
        state = Core.replay(response.snapshot.state, ops, new Date());
        persist();
      } else {
        var snapshot = await Api.getState();
        state = Core.replay(snapshot.state, ops, new Date());
        persist();
      }
      status = "ok";
      lastSyncAt = Date.now();
    } catch (error) {
      status = root.navigator.onLine ? "error" : "offline";
      lastError = { message: error.message || _t("同步失败"), code: error.code || "NETWORK" };
    } finally {
      syncing = false;
      emit("sync");
      if (hasPending()) scheduleSync(15_000);
    }
  }

  function refresh() {
    return sync("refresh");
  }

  function init() {
    if (root.addEventListener) {
      root.addEventListener("online", function () {
        if (status === "offline") { status = "idle"; emit("status"); }
        if (hasPending()) sync("online");
      });
      root.addEventListener("offline", function () {
        status = "offline";
        emit("status");
      });
      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "visible" && hasPending()) sync("visible");
      });
      root.addEventListener("focus", function () {
        if (hasPending()) sync("focus");
      });
    }
    if (!needsOnboarding()) scheduleSync(300);
    setInterval(function () {
      if (document.visibilityState !== "visible") return;
      if (hasPending()) sync("interval");
      else if (Date.now() - lastSyncAt > 5 * 60_000) sync("refresh");
    }, 60_000);
  }

  root.ChallengeStore = {
    get state() { return state; },
    get ops() { return ops; },
    get pendingPhotos() { return pendingPhotos; },
    get status() { return status; },
    get lastError() { return lastError; },
    get lastSyncAt() { return lastSyncAt; },
    activeChild: activeChild,
    setActiveChild: setActiveChild,
    soundOn: soundOn,
    setSound: setSound,
    cardFontPrefs: cardFontPrefs,
    setCardFontRandom: setCardFontRandom,
    setCardFontPool: setCardFontPool,
    needsOnboarding: needsOnboarding,
    fetchRemoteChildren: fetchRemoteChildren,
    adopt: adopt,
    declineAdopt: declineAdopt,
    skipAdopt: skipAdopt,
    createFamily: createFamily,
    addChild: addChild,
    dispatch: dispatch,
    makeOp: makeOp,
    addCheckin: addCheckin,
    addRedemption: addRedemption,
    addPenaltyLog: addPenaltyLog,
    queuePhoto: queuePhoto,
    photoUrl: photoUrl,
    isPendingPhoto: isPendingPhoto,
    sync: sync,
    init: init,
    subscribe: function (fn) { listeners.push(fn); },
    defaults: { goals: DEFAULT_GOALS, gifts: DEFAULT_GIFTS, penalties: DEFAULT_PENALTIES }
  };
})(typeof window !== "undefined" ? window : globalThis);
