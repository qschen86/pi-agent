// 预跑确认的确定性失败记录（test-gates/preview-red/<代码树>.json）：预跑写（scripts/deploy-preflight.mjs →
// run-test-gate.mjs 的 previewRedFile），Web 服务在点部署时读。按「会话这份内容」的代码树取键，与 main 走到哪无关。
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const PREVIEW_RED_MAX_AGE_MS = 6 * 3600_000;
const SAFE_FILE = /^[\w@.+-]+(?:\/[\w@.+-]+)*$/;
export const previewRedFile = (root, tree) => join(root, 'test-gates', 'preview-red', `${tree}.json`);

/** 读一条仍然有效的记录；没有、过期、读不懂都返回 undefined。文件名、用例名只留安全的部分（它们会进发给会话的消息）。 */
export function readPreviewRed(root, tree, { now = Date.now(), maxAgeMs = PREVIEW_RED_MAX_AGE_MS } = {}) {
  if (!/^[0-9a-f]{40,64}$/.test(String(tree))) return undefined;
  let r;
  try { r = JSON.parse(readFileSync(previewRedFile(root, tree), 'utf8')); } catch { return undefined; }
  const age = now - r?.at;
  if (r?.version !== 1 || !(age >= 0 && age <= maxAgeMs) || !Array.isArray(r.failures)) return undefined;
  const failures = r.failures
    .filter(f => typeof f?.file === 'string' && SAFE_FILE.test(f.file) && !f.file.split('/').includes('..'))
    .slice(0, 20)
    .map(f => ({ file: f.file, tests: (Array.isArray(f.tests) ? f.tests : []).filter(t => typeof t === 'string').slice(0, 8).map(t => t.replace(/[\u0000-\u001f\u007f`]/g, ' ').trim().slice(0, 160)).filter(Boolean) }));
  const typecheck = r.typecheck === true;
  if (!failures.length && !typecheck) return undefined;
  return { at: r.at, complete: r.complete === true, typecheck, failures };
}

/** 一条记录只拦一次：交给会话之后就删掉，之后同一份内容再点部署照常进门禁，由门禁裁决（预跑误判不会把人卡住） */
export function clearPreviewRed(root, tree) {
  if (/^[0-9a-f]{40,64}$/.test(String(tree))) rmSync(previewRedFile(root, tree), { force: true });
}
