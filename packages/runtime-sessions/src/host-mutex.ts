/** Local-host Lamport bakery mutex. No lease, clock expiry, or shared-lock deletion.
 * Each synchronous critical section owns a unique intent. Only an OS-confirmed dead
 * local PID is skipped; unreadable/foreign/live owners remain fences. Dead intents
 * stay as evidence so concurrent recovery never unlinks a successor's lock.
 * A live PID that the OS started after the intent was last written is a reused PID,
 * not the intent's owner (2026-12-08: a Nov 14 intent fenced every scope once macOS
 * gave its PID to sirittsd), so that intent counts as dead too.
 */
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
interface Intent { version: 1; pid: number; host: string; ticket: number | null }
const host = createHash("sha256").update(hostname()).digest("hex").slice(0, 16);
const pattern = /^([a-f0-9]{16})-([1-9][0-9]*)-([a-f0-9-]{36})\.json$/;
function dead(pid: number): boolean {
 try { process.kill(pid, 0); return false; }
 catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}
// Only intents untouched this long pay for a process-start lookup; a real owner holds
// the mutex for one synchronous section, so it is never this old in practice.
const REUSE_CHECK_AFTER_MS = 5_000;
const reused = new Set<string>();
/** Seconds since the process started, from ps etime ([[dd-]hh:]mm:ss); undefined when unknown. */
function elapsedSeconds(pid: number): number | undefined {
 let out: string;
 try { out = execFileSync("ps", ["-o", "etime=", "-p", String(pid)], {encoding: "utf8", env: {...process.env, LC_ALL: "C"}, timeout: 2_000, stdio: ["ignore", "pipe", "ignore"]}).trim(); }
 catch { return; }
 const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(out);
 if (!match) return;
 const [, d, h, m, sec] = match;
 return ((Number(d ?? 0) * 24 + Number(h ?? 0)) * 60 + Number(m)) * 60 + Number(sec);
}
/** True only with OS proof that the live process holding `pid` started after the intent was written. */
function reusedPid(path: string, name: string, pid: number): boolean {
 if (reused.has(name)) return true;
 let written: number;
 try { written = statSync(path).mtimeMs; } catch { return false; }
 const now = Date.now();
 if (now - written < REUSE_CHECK_AFTER_MS) return false;
 const elapsed = elapsedSeconds(pid);
 if (elapsed === undefined) return false;
 // etime is whole seconds (floored); allow one second of slack so a real owner never looks younger.
 const startedAt = now - (elapsed + 1) * 1000;
 if (startedAt <= written) return false;
 reused.add(name);
 return true;
}
function intents(dir: string, own: string): Array<{name: string; ticket: number | null}> | undefined {
 const result: Array<{name: string; ticket: number | null}> = [];
 for (const name of readdirSync(dir)) {
  if (name === own || name.endsWith(".tmp")) continue;
  const match = pattern.exec(name);
  if (!match || match[1] !== host || !Number.isSafeInteger(Number(match[2]))) return;
  const pid = Number(match[2]);
  // Filename ownership is published atomically even if death interrupted its content.
  if (dead(pid) || reusedPid(join(dir, name), name, pid)) continue;
  let value: Intent;
  try { value = JSON.parse(readFileSync(join(dir, name), "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; return; }
  if (!value || value.version !== 1 || value.pid !== pid || value.host !== host || !(value.ticket === null || Number.isSafeInteger(value.ticket) && value.ticket > 0)) return;
  result.push({name, ticket: value.ticket});
 }
 return result;
}
/** fn must be synchronous; this mutex covers host publication, never native execution. */
export function withHostMutex<T>(root: string, fn: () => T): T | {status: "busy"} {
 // Old ownerless locks cannot be proven dead and need explicit host reconciliation.
 if (existsSync(join(root, "admission.lock"))) return {status: "busy"};
 const dir = join(root, "admission-intents"); mkdirSync(dir, {recursive: true, mode: 0o700});
 const name = `${host}-${process.pid}-${randomUUID()}.json`, file = join(dir, name), temporary = file + ".tmp";
 const value: Intent = {version: 1, pid: process.pid, host, ticket: null};
 // Intents serialize live local processes; durable business ledgers fsync separately.
 // A host power loss kills every contender, so intent publication needs visibility, not disk flush.
 const fd = openSync(file, "wx", 0o600);
 try {
  try { writeFileSync(fd, JSON.stringify(value)); } finally { closeSync(fd); }
  const before = intents(dir, name); if (!before) return {status: "busy"};
  value.ticket = before.reduce((max, i) => Math.max(max, i.ticket ?? 0), 0) + 1;
  if (!Number.isSafeInteger(value.ticket)) return {status: "busy"};
  const next = openSync(temporary, "wx", 0o600);
  try { writeFileSync(next, JSON.stringify(value)); } finally { closeSync(next); }
  renameSync(temporary, file);
  const after = intents(dir, name);
  if (!after || after.some(i => i.ticket === null || i.ticket < value.ticket! || i.ticket === value.ticket && i.name < name)) return {status: "busy"};
  return fn();
 } finally {
  // Only our UUID is removed. Other owners (including dead owners) are immutable.
  if (existsSync(temporary)) unlinkSync(temporary);
  unlinkSync(file);
 }
}
