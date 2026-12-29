/**
 * 读各 runtime 的私有记忆（全部只读）：Claude / Codex 用 packages/runtime-memory 的只读读取器，
 * Pi 走 pi-runtime 的只读快照接口（不打开 Hermes 的库）。读不到的 runtime 如实标出，不当成「没有冲突」。
 */
import { existsSync } from 'node:fs';
import { ClaudeMemoryReader, claudeConfigDir, listClaudeMemoryProjects } from '../../../../../packages/runtime-memory/src/native/claude.js';
import { CodexMemoryReader } from '../../../../../packages/runtime-memory/src/native/codex.js';
import type { MemorySnapshot } from '../../../../../packages/runtime-memory/src/index.js';
import type { RuntimeRead } from './service.js';
import { claudeProjectOf, claudeStatements, codexStatements, piStatements } from './sources.js';
import type { AlignRuntime, RuntimeStatement } from './types.js';

export interface RuntimeReaderOptions {
  /** 平台已知的项目名（Claude 目录键、Pi 项目库按它认） */
  projects: () => string[];
  /** Pi 快照接口要的工作目录（仓库根） */
  workspace: string;
  pi?: { browse(workspace: string, project?: string | null, opts?: { provenance?: boolean }): Promise<{ projects: string[]; snapshots: MemorySnapshot[] }> };
  claudeDir?: string;
  codexHome?: string;
  log?: (m: string) => void;
}

export function createRuntimeReader(opts: RuntimeReaderOptions): () => Promise<RuntimeRead> {
  const claude = new ClaudeMemoryReader();
  const codex = new CodexMemoryReader(opts.codexHome);
  return async () => {
    const statements: RuntimeStatement[] = [];
    const observed: AlignRuntime[] = [];
    const unavailable: string[] = [];
    const projects = opts.projects();
    try {
      const dir = opts.claudeDir ?? claudeConfigDir();
      if (existsSync(dir)) {
        for (const p of listClaudeMemoryProjects(dir)) statements.push(...claudeStatements(claude.read(p), p.dir, claudeProjectOf(p.key, projects)));
        observed.push('claude-code');
      } else unavailable.push('Claude 记忆');
    } catch (e) { unavailable.push('Claude 记忆'); opts.log?.(`读 Claude 记忆失败：${(e as Error).message}`); }
    try {
      const snap = codex.read();
      if (snap.status === 'ready') { statements.push(...codexStatements(snap, codex.root)); observed.push('codex'); } else unavailable.push('Codex 记忆');
    } catch (e) { unavailable.push('Codex 记忆'); opts.log?.(`读 Codex 记忆失败：${(e as Error).message}`); }
    if (opts.pi) {
      try {
        const g = await opts.pi.browse(opts.workspace, null);
        for (const s of g.snapshots) statements.push(...piStatements(s, 'global'));
        for (const name of g.projects.filter(p => projects.includes(p))) {
          // 项目库带写入来源可能超过 pi-runtime 的 10 MB 快照上限：退一步只读内容（追不到出处会话，不会被判「你改口了」）
          const r = await opts.pi.browse(opts.workspace, name).catch(() => opts.pi!.browse(opts.workspace, name, { provenance: false }));
          for (const s of r.snapshots) statements.push(...piStatements(s, name));
        }
        observed.push('pi');
      } catch (e) { unavailable.push('Pi 记忆'); opts.log?.(`读 Pi 记忆失败：${(e as Error).message}`); }
    } else unavailable.push('Pi 记忆');
    return { statements, observed, unavailable };
  };
}
