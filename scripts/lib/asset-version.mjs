import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** 宿主计算发布版本的唯一实现：取文件字节 SHA-256 前 12 位。 */
export function assetVersionOfBytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 12);
}

export function assetVersion(absPath) {
  return assetVersionOfBytes(readFileSync(absPath));
}

/** 从 index.html 提取 JS/CSS 引用及其 ?v=（无 ?v 或重复 v 记为无效）。 */
export function assetReferences(html) {
  return [...html.matchAll(/(?:src|href)="(\/(?:[^"?]+\.(?:js|css))(?:\?[^"]*)?)"/g)].map((m) => {
    const url = new URL(m[1], "http://console.test");
    const versions = url.searchParams.getAll("v");
    return { path: url.pathname, versions, version: versions.length === 1 ? versions[0] : null };
  });
}
