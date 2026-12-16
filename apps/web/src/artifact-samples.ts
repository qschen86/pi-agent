/**
 * 产物库「示例作品」（需求 v4.35 A5）：可选应用关着时，也能在产物库里试玩它，数据全是虚构的，关掉就还原。
 *
 * - 页面：`/samples/<产物 id>/…` 和 `/games/<产物 id>/…` 读同一份静态文件，不受应用开关影响；
 *   首页 HTML 最前面插一个 `sample-mode.js`，把本地存储换成只活在这次打开里的内存版、关掉离线缓存注册，
 *   试玩不会写进正式进度。
 * - 心愿挑战岛要服务端：见 challenge-sample.ts（属于挑战岛应用，由 server.ts 装配；基础应用不依赖它）。
 */

export interface ArtifactSample {
  /** 产物 id（静态目录） */
  id: string;
  /** 拥有它的可选应用 */
  app: string;
  /** 正式版在产物库里的分类 */
  category: string;
  name: string;
  emoji: string;
  summary: string;
  /** 试玩开始时预先放进（内存版）本地存储的键值：跳过「这台手机是谁」之类的首次引导 */
  seed?: Record<string, string>;
}

export const ARTIFACT_SAMPLES: readonly ArtifactSample[] = [
  {
    id: "challenge-island", app: "challenge", category: "games", name: "心愿挑战岛", emoji: "🌟", summary: "每天的小目标，打卡攒星星换心愿",
    // 直接以虚构的小满进入（孩子 id 与 challenge-sample.ts 的虚构账本一致）
    seed: { "wci.onboarded.v1": "1", "wci.prefs.v1": JSON.stringify({ childId: "sample-child-xiaoman", sound: true }) },
  },
  { id: "ring-toss", app: "ring-toss", category: "games", name: "夜市套圈摊", emoji: "⭕", summary: "自选奖品的物理套圈" },
  { id: "word-detective", app: "games", category: "games", name: "单词侦探", emoji: "🕵️", summary: "找主语、动词、宾语，再变疑问句" },
];

export const SAMPLE_SCRIPT = "/samples/sample-mode.js";

export function sampleOf(id: string): ArtifactSample | undefined {
  return ARTIFACT_SAMPLES.find((sample) => sample.id === id);
}

/** 试玩页首页：在 <head> 一开头插入试玩脚本，让它先于应用自己的脚本执行。 */
export function withSampleScript(html: string): string {
  const tag = `<script src="${SAMPLE_SCRIPT}"></script>`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}\n    ${tag}`) : `${tag}\n${html}`;
}

/**
 * 试玩脚本：比应用自己的脚本先跑。
 * 本地存储换成内存版（关掉就没了，也不会混进正式进度）；IndexedDB 不给（挑战岛的待传照片队列会自动退回直接上传）；
 * 不注册离线缓存（试玩页不该被缓存成可离线的正式版）。
 */
const SEEDS = Object.fromEntries(ARTIFACT_SAMPLES.filter((sample) => sample.seed).map((sample) => [`/samples/${sample.id}/`, sample.seed]));

export const SAMPLE_MODE_JS = `(function () {
  "use strict";
  var mem = Object.create(null);
  var seeds = ${JSON.stringify(SEEDS)};
  Object.keys(seeds).forEach(function (prefix) {
    if (location.pathname.indexOf(prefix) === 0) Object.keys(seeds[prefix]).forEach(function (k) { mem[k] = seeds[prefix][k]; });
  });
  var storage = {
    getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
    setItem: function (k, v) { mem[String(k)] = String(v); },
    removeItem: function (k) { delete mem[String(k)]; },
    clear: function () { mem = Object.create(null); },
    key: function (i) { var keys = Object.keys(mem); return i < keys.length ? keys[i] : null; },
    get length() { return Object.keys(mem).length; }
  };
  try { Object.defineProperty(window, "localStorage", { configurable: true, get: function () { return storage; } }); } catch (e) { /* 改不了就用原样 */ }
  try { Object.defineProperty(window, "indexedDB", { configurable: true, get: function () { return undefined; } }); } catch (e) { /* 同上 */ }
  try { if (navigator.serviceWorker) navigator.serviceWorker.register = function () { return Promise.reject(new Error("试玩不注册离线缓存")); }; } catch (e) { /* 同上 */ }
  window.__piSample = true;
})();
`;
