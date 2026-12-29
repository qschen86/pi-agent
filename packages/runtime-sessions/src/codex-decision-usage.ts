import type { DatabaseSync } from "node:sqlite";

// The platform's usage month starts at midnight in Shanghai, regardless of the host's TZ.
function monthStart(now: number) {
  const offset = 8 * 3600_000;
  const date = new Date(now + offset);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) - offset;
}

// Old receipts replace the provider with "local" on fallback. Only an attempted Google
// request has elapsedMs, so a missing key or a purely local recommendation never counts.
const receiptCalls = `
  SELECT created, json_extract(result, '$.decision.status') AS status,
    json_extract(result, '$.decision.inputTokens') AS tokens
  FROM decisions WHERE created >= $start AND created < $end AND json_valid(result) AND (
    json_extract(result, '$.decision.provider') = 'gemini-decision-2' OR (
      json_extract(result, '$.decision.provider') = 'local' AND
      json_extract(result, '$.decision.elapsedMs') IS NOT NULL AND
      json_extract(result, '$.decision.status') IN ('timeout','transport','rate-limited','abstained')
    )
  )`;

// On the 31st a restart can evict the first day's receipts. Keep only anonymous
// usage for that overlap, without extending the 30-day request deduplication window.
export function pruneDecisionReceipts(db: DatabaseSync, now: number) {
  const start = monthStart(now);
  const cutoff = now - 30 * 86400_000;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("CREATE TABLE IF NOT EXISTS expired_usage (created INTEGER, status TEXT, tokens INTEGER)");
    db.prepare("DELETE FROM expired_usage WHERE created < ?").run(start);
    if (cutoff > start) db.prepare("INSERT INTO expired_usage " + receiptCalls).run({ $start: start, $end: cutoff });
    db.prepare("DELETE FROM decisions WHERE created < ?").run(cutoff);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const statuses = ["selected", "abstained", "blocked", "invalid", "timeout", "transport", "rate-limited"];
// https://ai.google.dev/gemini-api/docs/pricing#gemini-decision-2 — standard tier, input only.
const usdPerMillion = 0.10;

export function decisionMonth(db: DatabaseSync | undefined, now: number) {
  const start = monthStart(now);
  let last: { at: number; status: string } | undefined;
  let count = 0, metered = 0, inputTokens = 0;
  if (db) {
    // Read pre-upgrade databases too, even before the first selection has opened them for writing.
    const archived = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='expired_usage'").get();
    const query = receiptCalls + (archived ? `
      UNION ALL SELECT created, status, tokens FROM expired_usage WHERE created >= $start AND created < $end` : "");
    for (const row of db.prepare(query).iterate({ $start: start, $end: now + 1 })) {
      const { created, status, tokens } = row;
      if (typeof created !== "number" || typeof status !== "string" || !statuses.includes(status)) continue;
      count++;
      if (!last || last.at <= created) last = { at: created, status };
      if (typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 0) {
        metered++;
        inputTokens += tokens;
      }
    }
  }
  return { calls: count, metered, inputTokens, last, usdPerMillion,
    estimatedUsd: count > 0 && !metered ? null : inputTokens * usdPerMillion / 1_000_000 };
}
