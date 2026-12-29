import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { googleCodexDecision } from "@pi-agent/runtime-sessions";

// Read only the host's private key file. Never load it into process.env (inherited by agent tools).
export function readDecisionKey(file = join(homedir(), ".config", "heji", "decision-m1.env")): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (stat.uid !== process.getuid?.() || (stat.mode & 0o077) || !stat.isFile() || stat.size > 4096) return;
    return /^GEMINI_API_KEY=([A-Za-z0-9._-]{20,256})\r?$/m.exec(readFileSync(fd, "utf8"))?.[1];
  } catch { return; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function createCodexDecisionProvider(request: typeof fetch = fetch) {
  return googleCodexDecision(() => readDecisionKey(), request);
}
