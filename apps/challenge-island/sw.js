/*
 * Service Worker：缓存页面外壳，断网也能打开。
 * 版本来自同目录的 version.json（全部运行时文件的内容哈希），换版本时清掉旧缓存。
 * 只接管本产物目录下的请求，/api/challenge 与照片请求不经过这里。
 * 手写字体（fonts/*.woff2）不进 SHELL：第一次用到某一种字体时才下载，
 * 之后由下面 fetch 里的 cache.put 自动缓存，断网再选同一字体也能用。
 */
const CACHE_PREFIX = "challenge-island-";

const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./js/core.js",
  "./js/api.js",
  "./js/store.js",
  "./js/audio.js",
  "./js/mascot.js",
  "./js/fx.js",
  "./js/photo.js",
  "./js/poem.js",
  "./js/icon.js",
  "./js/font-cover.js",
  "./js/card.js",
  "./js/capsule.js",
  "./js/i18n.js",
  "./js/i18n-en.js",
  "./js/app.js",
  "./js/register-sw.js"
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
  const scopePath = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scopePath) || url.pathname.indexOf("/api/") >= 0) return;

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

      if (cached) {
        if (url.pathname.endsWith("/version.json")) return (await network) || cached;
        return cached;
      }

      const res = await network;
      if (res) return res;

      if (req.mode === "navigate") {
        const shell = (await cache.match("./index.html", { ignoreSearch: true })) || (await cache.match("./"));
        if (shell) return shell;
      }
      return new Response("离线了，先用之前缓存的页面吧。", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    })()
  );
});
