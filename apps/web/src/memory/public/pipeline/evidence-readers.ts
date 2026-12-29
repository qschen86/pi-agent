import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ProbeReaders } from '../../../../../../packages/runtime-sessions/src/memory-probes.js';

/**
 * 取证项读取器（只读本机文件）：强约束规则按功能事实核对时，回合开始 / 结束各读一次，比较前后有没有变化。
 * - android-release：原生 App 发布目录的 release.json（打包发布脚本写它）→ {versionCode, versionName, sha256}；没有发布过 = null。
 * - live-deploy：deploys.log 里最近一次部署成功（deploy … ok）的提交与时间 → {commit, at}。
 * - deploy-request：按会话读 when-idle/requests/*.json 排队请求 + when-idle/history.log 最近一次部署结局 → {queued, latest}。
 */
export function evidenceReaders(opts: { releaseDir?: string; guiRoot?: string }): ProbeReaders {
  const guiRoot = opts.guiRoot ?? process.env['PI_AGENT_GUI_ROOT'] ?? join(homedir(), '.pi-agent-gui');
  return {
    'android-release': async () => {
      if (!opts.releaseDir) return null;
      try {
        const j = JSON.parse(await readFile(join(opts.releaseDir, 'release.json'), 'utf8')) as { versionCode?: unknown; versionName?: unknown; sha256?: unknown };
        return { versionCode: j.versionCode ?? null, versionName: j.versionName ?? null, sha256: j.sha256 ?? null };
      } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
    },
    'live-deploy': async () => {
      let log: string;
      try { log = await readFile(join(guiRoot, 'deploys.log'), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
      const lines = log.trimEnd().split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const m = /^(\S+(?: \S+)?)\tdeploy\t(\w+)\tok\s*$/.exec(lines[i]!);
        if (m) return { commit: m[2], at: m[1] };
      }
      return null;
    },
    'deploy-request': async (ctx) => {
      const sessionId = ctx?.sessionId;
      if (!sessionId) return null;
      const ids = new Set([sessionId, ...(ctx?.nativeSessionId ? [ctx.nativeSessionId] : [])]);
      const queued: Array<{ id: string; sha: string; requestedAt: string }> = [];
      const reqDir = join(guiRoot, 'when-idle', 'requests');
      try {
        const files = (await readdir(reqDir)).filter(f => f.endsWith('.json') && !f.startsWith('.')).sort();
        for (const f of files) {
          try {
            const raw = JSON.parse(await readFile(join(reqDir, f), 'utf8')) as { id?: unknown; sha?: unknown; requestedAt?: unknown; notifySession?: unknown };
            if (typeof raw.notifySession === 'string' && ids.has(raw.notifySession) && typeof raw.id === 'string' && typeof raw.sha === 'string') {
              queued.push({ id: raw.id, sha: raw.sha.slice(0, 12), requestedAt: typeof raw.requestedAt === 'string' ? raw.requestedAt : '' });
            }
          } catch { /* 跳过半写入或损坏文件 */ }
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }

      let latest: { sha: string; outcome: 'ok' | 'failed'; rawOutcome: string; at: string } | null = null;
      try {
        const raw = await readFile(join(guiRoot, 'when-idle', 'history.log'), 'utf8');
        const lines = raw.trimEnd().split('\n');
        // history.log 格式：时间 \t 短 sha \t 结果（ok / failed:3 / already-live …） \t 会话 id \t 备注 [\t 提交标题]
        for (let i = lines.length - 1; i >= 0; i--) {
          const cols = lines[i]!.split('\t');
          if (cols.length < 4) continue;
          const [at, sha, rawOutcome, notifySession] = cols;
          if (!notifySession || !ids.has(notifySession)) continue;
          const out = (rawOutcome ?? '').trim();
          if (out === 'ok' || out === 'already-live') {
            latest = { sha: (sha ?? '').slice(0, 12), outcome: 'ok', rawOutcome: out, at: at ?? '' };
            break;
          }
          if (out === 'failed' || out.startsWith('failed:')) {
            latest = { sha: (sha ?? '').slice(0, 12), outcome: 'failed', rawOutcome: out, at: at ?? '' };
            break;
          }
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      return { queued, latest };
    }
  };
}
