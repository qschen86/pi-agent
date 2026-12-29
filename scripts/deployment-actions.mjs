// Short kernel-owned critical sections shared by HTTP cancellation and cutover.
import { execFileSync } from 'node:child_process';
import { openSync, closeSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
export function deploymentActionsSupported(root) {
  try { return readFileSync(join(root, 'control', 'deployment-actions.version'), 'utf8').trim() === '1'; }
  catch { return false; }
}
export function withDeploymentActions(home, action) {
  mkdirSync(home, { recursive: true });
  const fd = openSync(join(home, '.actions.mutex'), 'a');
  try {
    execFileSync('/usr/bin/lockf', ['-s', '-t', '5', '3'], { stdio: ['ignore', 'pipe', 'pipe', fd] });
    return action();
  } finally { closeSync(fd); }
}
// A cancellation removes a request, not necessarily its commit. Only an active
// request from this attempt for the identical commit can cover a removed one.
function stillCovered(dir, requests) {
  const active = new Set(), removed = new Set();
  for (const q of requests) {
    let current;
    try { current = JSON.parse(readFileSync(join(dir, `${q.id}.json`), 'utf8')); }
    catch (error) {
      // Older progress files lack per-request SHAs. Require every original ID.
      if (error.code !== 'ENOENT' || !/^[0-9a-f]{40}$/.test(q.sha ?? '')) return false;
      removed.add(q.sha);
      continue;
    }
    if (!q.startedAt || current?.id !== q.id || current.startedAt !== q.startedAt || (q.sha && current.sha !== q.sha)) return false;
    active.add(q.sha);
  }
  return [...removed].every(sha => active.has(sha));
}
export function transitionDeployment(file, sha, phase) {
  return withDeploymentActions(dirname(file), () => {
    const p = JSON.parse(readFileSync(file, 'utf8'));
    if (!sha || p.sha !== sha) {
      if (p.requests?.length) throw new Error('部署版本已变化');
      return true; // An optional progress file for an unrelated manual run is not ours to update.
    }
    if (['preparing', 'idle', 'waiting', 'switching'].includes(phase) && Array.isArray(p.requests) && p.requests.length &&
        !stillCovered(join(dirname(file), 'requests'), p.requests)) return false;
    if (p.phase !== phase) {
      const at = new Date().toISOString(); p.phase = phase; p.since = at;
      p.steps.push({ phase, at }); writeFileSync(file + '.tmp', JSON.stringify(p)); renameSync(file + '.tmp', file);
    }
    return true;
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { if (!transitionDeployment(...process.argv.slice(2))) process.exitCode = 77; }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
