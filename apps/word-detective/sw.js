/*
 * Service Worker：把页面外壳缓存到本地，之后断网也能玩。
 * 版本来自同目录的 version.json（内容哈希），缓存名带版本号，
 * activate 时清掉旧版本；页面发现服务端有新版本时发 sync-version 重新预热。
 */
const CACHE_PREFIX = "word-detective-";

const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./icon.svg",
  "./js/register-sw.js",
  "./js/content.js",
  "./js/rules.js",
  "./js/store.js",
  "./js/audio.js",
  "./js/mascot.js",
  "./js/fx.js",
  "./js/capsule.js",
  "./js/i18n.js",
  "./js/i18n-en.js",
  "./js/app.js",
];

let cacheName = null;
let versionPromise = null;

function loadVersion() {
  if (versionPromise) return versionPromise;
  versionPromise = fetch("./version.json", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : null))
    .then((meta) => (meta && typeof meta.version === "string" && meta.version ? meta.version : "dev"))
    .catch(() => "dev");
  return versionPromise;
}

function currentCache() {
  if (cacheName) return Promise.resolve(cacheName);
  return loadVersion().then((version) => {
    cacheName = CACHE_PREFIX + version;
    return cacheName;
  });
}

function dropStale(keep) {
  return caches
    .keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== keep).map((key) => caches.delete(key))));
}

async function precache() {
  const name = await currentCache();
  const cache = await caches.open(name);
  await cache.addAll(SHELL.map((url) => new Request(url, { cache: "reload" })));
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().catch(() => undefined).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(currentCache().then(dropStale).catch(() => undefined).then(() => self.clients.claim()));
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "sync-version") {
    cacheName = null;
    versionPromise = null;
    event.waitUntil(
      currentCache()
        .then(dropStale)
        .then(() => precache())
        .catch(() => undefined)
        .then(() => {
          if (event.source && "postMessage" in event.source) event.source.postMessage({ type: "version-synced" });
        })
    );
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const name = await currentCache();
      const cache = await caches.open(name);
      const key = new Request(url.pathname, { mode: "same-origin" });
      const cached = await cache.match(key, { ignoreSearch: true });

      const network = fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === "basic") cache.put(key, res.clone());
          return res;
        })
        .catch(() => null);

      if (cached) return cached;

      const res = await network;
      if (res) return res;

      if (req.mode === "navigate") {
        const shell = (await cache.match("./index.html", { ignoreSearch: true })) || (await cache.match("./"));
        if (shell) return shell;
      }
      return new Response("离线了，先用之前缓存的页面吧。", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    })()
  );
});
