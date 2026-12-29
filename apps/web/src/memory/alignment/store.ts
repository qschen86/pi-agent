/** 记忆对齐的状态文件：memory-public/alignment/state.json（原子写；坏文件当空状态并留备份）。 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '../store.js';
import { emptyAlignState, type AlignState } from './types.js';

const RUNS_KEEP = 60;
const SESSIONS_KEEP_DAYS = 40;
const DAY_MS = 86_400_000;

export class AlignStore {
  readonly dir: string;
  constructor(root: string) { this.dir = join(root, 'alignment'); }
  get file(): string { return join(this.dir, 'state.json'); }

  read(): AlignState {
    if (!existsSync(this.file)) return emptyAlignState();
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<AlignState>;
      if (raw.version !== 1) throw new Error('version');
      return { ...emptyAlignState(), ...raw, pairs: raw.pairs ?? {}, missing: raw.missing ?? {}, findings: raw.findings ?? {}, sessions: raw.sessions ?? [], runs: raw.runs ?? [] } as AlignState;
    } catch {
      try { copyFileSync(this.file, `${this.file}.bad-${Date.now()}`); } catch { /* 备份失败也不能挡住 */ }
      return emptyAlignState();
    }
  }

  write(state: AlignState, now: Date): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const cutoff = now.getTime() - SESSIONS_KEEP_DAYS * DAY_MS;
    state.sessions = state.sessions.filter(s => Date.parse(s.at) >= cutoff);
    state.runs = state.runs.slice(-RUNS_KEEP);
    atomicWrite(this.file, JSON.stringify(state));
  }
}
