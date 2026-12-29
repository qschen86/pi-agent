import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type PreviewKill = (pid: number, signal: NodeJS.Signals) => void;

const alivePid = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 1 ? value : undefined;

/**
 * 会话退出（归档 / 交接 / 删除 / 服务关闭）时，回收工作区 `.ui-refinement-runs/<runId>/` 里登记过、
 * 还没停掉的预览与页面服务（`server.json` / `preview-server.json`）。
 * 先停公开预览转发进程，再按进程组停页面服务（start-target / preview.mjs 都是 detached 启动，组长 pid = 记录的 pid），
 * 组不在时退回停单个进程；已退出或没有权限的跳过，不影响会话收尾。
 */
export function reapWorkspacePreviews(
  workspace: string,
  kill: PreviewKill = (pid, signal) => { process.kill(pid, signal); }
): number[] {
  if (!workspace) return [];
  const root = join(resolve(workspace), ".ui-refinement-runs");
  if (!existsSync(root)) return [];
  let dirs: string[];
  try {
    dirs = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch { return []; }
  const stopped: number[] = [];
  const signal = (pid: number, sig: NodeJS.Signals): boolean => {
    try { kill(pid, sig); return true; } catch { return false; }
  };
  for (const dir of dirs) {
    for (const name of ["server.json", "preview-server.json"]) {
      const file = join(root, dir, name);
      if (!existsSync(file)) continue;
      let record: { pid?: unknown; stoppedAt?: unknown; publicPreview?: { pid?: unknown } };
      try { record = JSON.parse(readFileSync(file, "utf8")); } catch { continue; }
      if (record?.stoppedAt) continue;
      const gateway = alivePid(record.publicPreview?.pid);
      if (gateway && signal(gateway, "SIGTERM")) stopped.push(gateway);
      const pid = alivePid(record.pid);
      if (!pid) continue;
      if (signal(-pid, "SIGTERM")) stopped.push(pid);
      else if (signal(pid, "SIGTERM")) stopped.push(pid);
    }
  }
  return stopped;
}
