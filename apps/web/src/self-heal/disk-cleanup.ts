/** 手动清理独立于自动回收。目录占用排行永远不参与目标解析。 */
import { createHash, randomUUID } from "node:crypto";
import { lstat, readdir, readFile, realpath, rm, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { MANUAL_WORKTREE_GRACE, type WorkspaceCleanup, type WorkspaceItem } from "./workspace-cleanup.js";
import type { HostGuardOptions } from "./host-guard.js";

type Kind = "npm" | "gradle" | "platform" | "build-tools" | "avd";
interface Target {
  kind: Kind;
  name: string;
  path: string;
  ini?: string;
}
interface Measurement {
  bytes: number;
  lastUsedAt: string;
  fingerprint: string;
}
type Candidate = (Target & Measurement) | WorkspaceItem;
const DAY = 86_400_000;
export const MAX_CLEANUP_ITEMS = 32;

async function children(parent: string, pattern: RegExp): Promise<string[]> {
  try {
    if (await realpath(parent) !== parent) return [];
    return (await readdir(parent, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && pattern.test(entry.name)).map(entry => entry.name);
  } catch { return []; }
}

async function targets(home: string): Promise<Target[]> {
  const out: Target[] = [{ kind: "npm", name: "npm", path: join(home, ".npm/_cacache") }];
  const gradle = join(home, ".gradle/caches");
  for (const version of await children(gradle, /^\d+(?:\.\d+){1,3}$/)) {
    out.push({ kind: "gradle", name: "Gradle " + version, path: join(gradle, version, "transforms") });
  }
  // 只考虑同类中有更新版本的组件。保留工具链、系统镜像及所有其他 SDK 内容。
  for (const kind of ["platform", "build-tools"] as const) {
    const parent = join(home, "Library/Android/sdk", kind === "platform" ? "platforms" : kind);
    const versions = await children(parent, kind === "platform" ? /^android-\d+$/ : /^\d+\.\d+\.\d+$/);
    // 空目录或安装中断的新版不能作为卸载旧版的依据。
    const installed = [];
    for (const version of versions) {
      const marker = join(parent, version, kind === "platform" ? "android.jar" : "aapt2");
      if (await lstat(marker).then(st => st.isFile(), () => false)) installed.push(version);
    }
    installed.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    for (const name of installed.slice(1)) out.push({ kind, name, path: join(parent, name) });
  }
  const avds = join(home, ".android/avd");
  for (const dir of await children(avds, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.avd$/)) {
    const name = dir.slice(0, -4);
    out.push({ kind: "avd", name, path: join(avds, dir), ini: join(avds, name + ".ini") });
  }
  return out;
}

export class DiskCleanup {
  private readonly plans = new Set<{ expires: number; items: Map<string, Candidate> }>();
  private scanning: Promise<{ items: Candidate[]; retained: Record<string, number> }> | null = null;

  constructor(
    private readonly home: string | undefined,
    private readonly now: () => Date,
    private readonly exec: NonNullable<HostGuardOptions["execAsync"]>,
    private readonly protectedPath: (path: string) => boolean,
    private readonly workspace: WorkspaceCleanup,
  ) {}

  private async discover(): Promise<Target[]> {
    if (!this.home) return [];
    // macOS 的临时测试目录可能经 /var → /private/var，先固定可信的 home。
    return targets(await realpath(resolve(this.home)));
  }

  private async measure(target: Target): Promise<Measurement | null> {
    const { path, ini } = target;
    try {
      if (await realpath(path) !== path || this.protectedPath(path)) return null;
      const root = await lstat(path);
      if (!root.isDirectory()) return null;
      const hash = createHash("sha256");
      let bytes = 0, last = 0, count = 0;
      const cutoff = this.now().getTime() - DAY;
      // 目录遍历本身会刷新目录访问时间。只按文件访问/修改和目录修改时间估算。
      const visit = async (file: string, depth: number): Promise<void> => {
        const st = await lstat(file);
        if (++count > 150000 || depth > 48 || st.dev !== root.dev || !(st.isFile() || st.isDirectory())) throw new Error("unsafe tree");
        hash.update(JSON.stringify([file, st.dev, st.ino, st.ctimeMs, st.mtimeMs, st.size]));
        last = Math.max(last, st.mtimeMs);
        if (file !== ini && st.isFile()) last = Math.max(last, st.atimeMs);
        if (last > cutoff) throw new Error("recent use");
        if (st.isFile()) {
          bytes += Math.min(st.size, st.blocks * 512);
        } else {
          for (const name of (await readdir(file)).sort()) {
            if (ini && name.endsWith(".lock")) throw new Error("AVD locked");
            await visit(join(file, name), depth + 1);
          }
        }
      };
      if (ini) {
        if (await realpath(ini) !== ini || this.protectedPath(ini) || !(await lstat(ini)).isFile()) return null;
        // 仅处理指向此设备的默认配置，扫描读取 ini 本身不会重置闲置时间。
        if ((await lstat(ini)).size > 16384) return null;
        const configured = /^path=(.+)$/m.exec(await readFile(ini, "utf8"))?.[1]?.trim();
        if (!configured || await realpath(configured) !== path) return null;
        await visit(ini, 0);
      }
      await visit(path, 0);
      if (!bytes) return null;
      return { bytes, lastUsedAt: new Date(last).toISOString(), fingerprint: hash.digest("hex") };
    } catch { return null; }
  }

  private async idle({ path, ini }: Target): Promise<boolean> {
    // 与自动清理一致，只有 lsof 明确无匹配（exit 1、无输出）才放行。
    const args = ["-nP", "+D", path];
    if (ini) args.push(ini);
    const r = await this.exec("/usr/sbin/lsof", args, { timeoutMs: 8000 });
    return !r.ok && !r.stdout.trim() && !r.stderr.trim();
  }

  async candidates(): Promise<Candidate[]> {
    return (await this.inventory()).items;
  }

  private inventory() {
    this.scanning ??= this.collect().finally(() => { this.scanning = null; });
    return this.scanning;
  }

  private async collect() {
    const items: Candidate[] = [];
    for (const target of await this.discover()) {
      const stats = await this.measure(target);
      if (stats && await this.idle(target)) items.push({ ...target, ...stats });
      if (items.length >= MAX_CLEANUP_ITEMS) break;
    }
    const retained: Record<string, number> = {};
    // 手动确认允许提前处理已闲置一小时的副本，其他安全条件与日常巡检相同。
    for await (const item of this.workspace.candidates(MANUAL_WORKTREE_GRACE, [], retained)) {
      if (item.bytes > 0) items.push(item);
    }
    return { items: items.sort((a, b) => b.bytes - a.bytes).slice(0, MAX_CLEANUP_ITEMS), retained };
  }

  async scan() {
    const { items: candidates, retained } = await this.inventory();
    const items = new Map<string, Candidate>(candidates.map(c => [randomUUID(), c]));
    const now = this.now().getTime();
    for (const plan of this.plans) if (plan.expires <= now) this.plans.delete(plan);
    if (items.size) {
      if (this.plans.size >= 8) this.plans.delete(this.plans.keys().next().value!);
      this.plans.add({ expires: now + 10 * 60_000, items });
    }
    return { retained, items: Array.from(items, ([id, { kind, name, bytes, lastUsedAt }]) => ({ id, kind, name, bytes, lastUsedAt })) };
  }

  async apply(ids: string[]) {
    const plan = [...this.plans].find(p => ids.length && ids.every(id => p.items.has(id)));
    if (!plan || plan.expires <= this.now().getTime() || new Set(ids).size !== ids.length) return null;
    this.plans.delete(plan);
    const removed: Candidate[] = [], skipped: string[] = [], failed: string[] = [];
    for (const id of ids) {
      const item = plan.items.get(id)!;
      let started = false;
      try {
        if (item.kind === "worktree" || item.kind === "template" || item.kind === "reverse") {
          started = true;
          if (await this.workspace.remove(item, MANUAL_WORKTREE_GRACE)) removed.push(item);
          else skipped.push(item.name);
          continue;
        }
        // 再确认版本仍旧、未被使用或替换，且当前仍在允许范围内。
        const target = (await this.discover()).find(t => t.path === item.path);
        if (!target || await realpath(item.path) !== item.path || !await this.idle(target)) { skipped.push(item.name); continue; }
        const current = await this.measure(target);
        if (!current || current.fingerprint !== item.fingerprint || current.lastUsedAt !== item.lastUsedAt
          || await realpath(item.path) !== item.path || this.protectedPath(item.path)
          || (target.ini && (await realpath(target.ini) !== target.ini || this.protectedPath(target.ini)))) {
          skipped.push(item.name);
          continue;
        }
        // 删除开始后失败可能只完成一部分，不能当作完整保留。
        started = true;
        await rm(item.path, { recursive: true });
        if (target.ini) await unlink(target.ini);
        removed.push(item);
      } catch { (started ? failed : skipped).push(item.name); }
    }
    return { removed, skipped, failed };
  }
}
