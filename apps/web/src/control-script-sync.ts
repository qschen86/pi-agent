import { copyFileSync, existsSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SCHEDULED_FILES } from "../../../scripts/control-versions.mjs";

/**
 * 定时任务脚本的控制目录副本跟着部署同步。
 *
 * launchd 跑的是 `<guiRoot>/control/` 下的副本，不是槽位里的代码；部署只换槽位，副本不会自己更新。
 * 2026-11-30 夜间回归改成「失败投自愈」后，线上副本还停在旧版，旧脚本照常往待办区建「每日完整回归未按时完成」。
 *
 * 这里只同步「已经装过」的脚本（副本存在才更新，没装过的不替你装），且只在本槽位就是当前生效槽位时执行
 * （候选槽位预热时不动线上）。launchd 的调度（plist）不在这里改，要改仍走对应的 install 脚本。
 * 控制器脚本（deploy-gui.sh、gui-service.mjs 等）有独立的安装流程，不在这个列表里。
 * 列表里的脚本只能依赖 Node 自带模块或同在列表里的脚本：副本是单文件复制过去的。
 * deploy-review.mjs：12-06 已改成「投自愈、不再建复盘会话」，但副本停在 11-26，每周一仍开会话建待办。
 */
export const SYNCED_CONTROL_SCRIPTS = SCHEDULED_FILES;

export interface ControlSyncResult { synced: string[]; skipped?: "not-current" | "no-scripts-dir"; }

const same = (a: string, b: string): boolean => { try { return readFileSync(a).equals(readFileSync(b)); } catch { return false; } };

export function syncControlScripts({ root, slotDir, files = SYNCED_CONTROL_SCRIPTS, log = () => {} }: { root: string; slotDir: string; files?: readonly string[]; log?: (message: string) => void }): ControlSyncResult {
  let isCurrent = false;
  try { isCurrent = realpathSync(join(root, "current")) === realpathSync(slotDir); } catch { /* 没有 current 链接：开发环境 */ }
  if (!isCurrent) return { synced: [], skipped: "not-current" };
  const scriptsDir = join(slotDir, "scripts");
  if (!existsSync(scriptsDir)) return { synced: [], skipped: "no-scripts-dir" };
  const synced: string[] = [];
  for (const name of files) {
    const source = join(scriptsDir, name), target = join(root, "control", name);
    if (!existsSync(source) || !existsSync(target) || same(source, target)) continue;
    const staged = `${target}.sync-tmp`;
    try {
      copyFileSync(source, staged);
      renameSync(staged, target);
      synced.push(name);
      log(`已把控制目录的 ${name} 同步到当前槽位版本`);
    } catch (e) {
      rmSync(staged, { force: true });
      log(`同步 ${name} 失败：${(e as Error).message}`);
    }
  }
  return { synced };
}
