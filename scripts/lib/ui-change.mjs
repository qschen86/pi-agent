/**
 * 前端界面改动的共享判定口径（scripts/ui-evidence.mjs 与 memory-enforcement.ts 的 R1 规则共用）。
 * 规则：只认 apps/<应用>/ 下的前端文件（js/css/html/svg/tsx/jsx/vue），或 public/ 开头的相对前端路径；
 * 排除测试、脚本、配置、临时/对照/产物/设计合同目录与上级路径。
 */
export const FRONTEND_EXT = "(?:js|css|html|tsx|jsx|vue|svg)";
export const FRONTEND_PATH = /(?:[^\s"'\\]*\/)?public\/[^\s"'\\]+\.(?:js|css|html|svg)\b|(?:[^\s"'\\]*\/)?apps\/[^\s"'\\/]+\/[^\s"'\\]+\.(?:js|svg)\b|[^\s"'\\]+\.(?:css|html|tsx|jsx|vue)\b/g;
export const APP_PATH = /^(?:(?:.*\/)?apps\/[^/]+\/|public\/)/;
export const SCRATCH_PATH = /(?:^|\/)(?:tmp|temp|before|after|shots|evidence|node_modules|\.design)\//i;
export const TEST_PATH = /(?:^|\/)(?:test|tests|__tests__|e2e|scripts)\/|\.(?:test|spec)\.|(?:^|\/)[^/]*\.config\./i;
/** 纯翻译词典与 Service Worker 脚本不是具体界面视图，不触发宿主截图或 R1 截图表要求。 */
export const NON_VISUAL_PATH = /(?:^|\/)(?:i18n(?:-[a-z0-9-]+)?\.js|sw\.js)$/i;

export const frontendFilesOf = (inputs) => {
  const out = new Set();
  for (const input of inputs ?? []) for (const m of String(input).match(FRONTEND_PATH) ?? []) {
    const path = m.replace(/^[\w.-]+:(?=[^/])/, "").replace(/^\//, "");
    if (APP_PATH.test(path) && !SCRATCH_PATH.test(path) && !TEST_PATH.test(path) && !NON_VISUAL_PATH.test(path) && !path.startsWith("../")) out.add(path);
  }
  return [...out];
};

export const isFrontendFile = (path) => frontendFilesOf([String(path ?? "")]).length > 0;

/** 仅因运行 version-web-assets 更新入口页资源版本号（无其他前端文件改动）不算界面视觉改动。 */
export const isOnlyAssetVersionBump = (files, toolCalls = []) =>
  files.length === 1
  && /(?:^|\/)index\.html$/i.test(files[0])
  && (toolCalls ?? []).some((t) => /version-web-assets/i.test(String(t)));

/** 改动文件归属的应用目录（apps/<id>/） */
export const appDirOf = (file) => {
  const m = String(file ?? "").replace(/^\.?\//, "").match(/^(apps\/[^/]+)\//);
  return m ? m[1] : undefined;
};
