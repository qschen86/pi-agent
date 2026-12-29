#!/usr/bin/env node
// 只读校验候选 index.html 里每个 JS/CSS 的 ?v= 是否等于候选文件字节重算值。
// 用法：node scripts/check-asset-versions.mjs [--repo <目录>]
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assetReferences, assetVersionOfBytes } from "./lib/asset-version.mjs";

export function checkAssetVersions(root) {
  const publicDir = join(root, "apps/web/public");
  const indexPath = join(publicDir, "index.html");
  if (!existsSync(indexPath)) {
    return { ok: false, files: ["apps/web/public/index.html"], problems: [{ file: "apps/web/public/index.html", reason: "缺少入口页 index.html" }] };
  }
  const problems = [];
  for (const ref of assetReferences(readFileSync(indexPath, "utf8"))) {
    const file = `apps/web/public${ref.path}`;
    const abs = join(publicDir, ref.path);
    if (!existsSync(abs)) {
      problems.push({ file, reason: "引用的资源文件不存在" });
      continue;
    }
    const actual = assetVersionOfBytes(readFileSync(abs));
    if (ref.versions.length !== 1 || ref.versions[0] !== actual) {
      problems.push({ file, reason: ref.versions.length ? `?v=${ref.versions.join(",")} 与重算值 ${actual} 不一致` : `缺少 ?v=，重算值 ${actual}`, actual });
    }
  }
  return { ok: problems.length === 0, files: [...new Set(problems.map((p) => p.file))], problems };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  let root = process.cwd();
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--repo" || args[i] === "--root") root = resolve(args[++i] ?? "");
    else { console.error(`不认识的参数：${args[i]}`); process.exit(64); }
  }
  const result = checkAssetVersions(root);
  if (!result.ok) {
    for (const p of result.problems) console.error(`${p.file}：${p.reason}`);
    console.error(`资源版本号与候选文件不一致（${result.files.join("、")}）。运行 node scripts/version-web-assets.mjs 更新后重新提交。`);
    process.exit(1);
  }
  console.log("资源版本号与候选文件一致");
}
