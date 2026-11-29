import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

/**
 * 仓库根：编译产物所在目录的上一级推不出来的时候会有坑。
 *
 * 平时从仓库 / worktree 里直接跑 `apps/web/src/main.ts`，往上三级就是仓库根；
 * 但线上是部署脚本把仓库克隆到 `<guiRoot>/slots/<槽位>` 再启动，往上三级拿到的是那份发布克隆。
 * 那个目录不在运行时允许的工作目录根里（`RT_WORKSPACE` 403），于是自愈的修复会话、worktree、
 * git 记账全部落不了地——2026-11-29 点「批准修复」没反应就是这个原因。
 *
 * 槽位是真正的仓库的克隆：它的 `remote.origin.url` 就指向要改的那份代码。只在目录确实落在
 * `<guiRoot>/slots` 下时才这么换，worktree / 仓库里跑的进程行为不变。
 */
export function resolveRepoRoot(from: string, env: NodeJS.ProcessEnv = process.env): string {
  const guiRoot = env["PI_AGENT_GUI_ROOT"];
  if (!guiRoot) return from;
  const slots = join(resolve(guiRoot), "slots");
  const here = resolve(from);
  if (here !== slots && !here.startsWith(`${slots}/`)) return from;
  const r = spawnSync("git", ["-C", here, "config", "--get", "remote.origin.url"], { encoding: "utf8", timeout: 5000 });
  const url = (r.stdout ?? "").trim();
  // 只认本机绝对路径的远端：仓库不在本机时，改的还是槽位自己
  if (!url.startsWith("/") || !existsSync(join(url, ".git"))) return from;
  return url;
}
