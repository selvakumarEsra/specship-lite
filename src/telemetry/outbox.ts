/**
 * The telemetry outbox (TELEM-DOC, REQ-TELEM-001): a table in the project's
 * local store that deterministic sources write and one sender drains. Rows
 * stay until they are sent, so events survive days offline.
 *
 * Row states: `pending` (waiting to go), `sent` (the backend accepted it or
 * already had it), `rejected` (the backend refused it — never retried) and
 * `withheld` (queued while the central level was `off` — never sent).
 */

import type { SqliteDatabase } from '../db/sqlite-adapter';
import type { TelemetryEnvelope } from './schemas';

export type OutboxStatus = 'pending' | 'sent' | 'rejected' | 'withheld';

export interface OutboxRow {
  eventId: string;
  schema: string;
  runId: string | null;
  envelope: TelemetryEnvelope;
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  createdAt: number;
  sentAt: number | null;
}

/** DDL shared by schema.sql's mirror and migration 14. */
export const OUTBOX_DDL = `
CREATE TABLE IF NOT EXISTS telemetry_outbox (
    event_id    TEXT PRIMARY KEY,
    schema      TEXT NOT NULL,
    run_id      TEXT,
    envelope    TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',
    attempts    INTEGER NOT NULL DEFAULT 0,
    last_error  TEXT,
    created_at  INTEGER NOT NULL,
    sent_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_telemetry_outbox_status ON telemetry_outbox(status, created_at);
CREATE INDEX IF NOT EXISTS idx_telemetry_outbox_run ON telemetry_outbox(run_id);
`;

interface Row {
  event_id: string;
  schema: string;
  run_id: string | null;
  envelope: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: number;
  sent_at: number | null;
}

function toRow(r: Row): OutboxRow {
  return {
    eventId: r.event_id,
    schema: r.schema,
    runId: r.run_id,
    envelope: JSON.parse(r.envelope) as TelemetryEnvelope,
    status: r.status as OutboxStatus,
    attempts: r.attempts,
    lastError: r.last_error,
    createdAt: r.created_at,
    sentAt: r.sent_at,
  };
}

/**
 * Store an envelope (REQ-TELEM-001.A3): a new id is inserted; a pending row
 * with the same id is replaced by this newer copy; a row in any other state is
 * left alone. Returns what happened.
 */
export function enqueueEvent(
  db: SqliteDatabase,
  envelope: TelemetryEnvelope,
  status: 'pending' | 'withheld' = 'pending',
): 'inserted' | 'replaced' | 'kept' {
  const existing = db
    .prepare('SELECT status FROM telemetry_outbox WHERE event_id = ?')
    .get(envelope.event_id) as { status: string } | undefined;
  if (!existing) {
    db.prepare(
      `INSERT INTO telemetry_outbox (event_id, schema, run_id, envelope, status, attempts, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    ).run(envelope.event_id, envelope.schema, envelope.run_id, JSON.stringify(envelope), status, Date.now());
    return 'inserted';
  }
  if (existing.status !== 'pending') return 'kept';
  db.prepare('UPDATE telemetry_outbox SET envelope = ?, schema = ?, run_id = ? WHERE event_id = ?').run(
    JSON.stringify(envelope),
    envelope.schema,
    envelope.run_id,
    envelope.event_id,
  );
  return 'replaced';
}

export function pendingEvents(db: SqliteDatabase, opts: { runId?: string; limit?: number } = {}): OutboxRow[] {
  const limit = opts.limit ?? 100_000;
  const rows = (
    opts.runId
      ? db
          .prepare(
            "SELECT * FROM telemetry_outbox WHERE status = 'pending' AND run_id = ? ORDER BY created_at, event_id LIMIT ?",
          )
          .all(opts.runId, limit)
      : db
          .prepare("SELECT * FROM telemetry_outbox WHERE status = 'pending' ORDER BY created_at, event_id LIMIT ?")
          .all(limit)
  ) as Row[];
  return rows.map(toRow);
}

export function getEvent(db: SqliteDatabase, eventId: string): OutboxRow | null {
  const r = db.prepare('SELECT * FROM telemetry_outbox WHERE event_id = ?').get(eventId) as Row | undefined;
  return r ? toRow(r) : null;
}

export function allEvents(db: SqliteDatabase): OutboxRow[] {
  return (db.prepare('SELECT * FROM telemetry_outbox ORDER BY created_at, event_id').all() as Row[]).map(toRow);
}

export function markSent(db: SqliteDatabase, eventIds: string[], at = Date.now()): void {
  const stmt = db.prepare(
    "UPDATE telemetry_outbox SET status = 'sent', sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE event_id = ?",
  );
  db.transaction(() => {
    for (const id of eventIds) stmt.run(at, id);
  })();
}

export function markRejected(db: SqliteDatabase, eventId: string, reason: string): void {
  db.prepare(
    "UPDATE telemetry_outbox SET status = 'rejected', attempts = attempts + 1, last_error = ? WHERE event_id = ?",
  ).run(reason.slice(0, 500), eventId);
}

export function markWithheld(db: SqliteDatabase, eventIds: string[]): void {
  const stmt = db.prepare("UPDATE telemetry_outbox SET status = 'withheld' WHERE event_id = ?");
  db.transaction(() => {
    for (const id of eventIds) stmt.run(id);
  })();
}

export function markAttemptFailed(db: SqliteDatabase, eventIds: string[], error: string): void {
  const stmt = db.prepare('UPDATE telemetry_outbox SET attempts = attempts + 1, last_error = ? WHERE event_id = ?');
  db.transaction(() => {
    for (const id of eventIds) stmt.run(error.slice(0, 500), id);
  })();
}

export function outboxCounts(db: SqliteDatabase): Record<OutboxStatus, number> {
  const counts: Record<OutboxStatus, number> = { pending: 0, sent: 0, rejected: 0, withheld: 0 };
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM telemetry_outbox GROUP BY status').all() as Array<{
    status: string;
    n: number;
  }>;
  for (const r of rows) if (r.status in counts) counts[r.status as OutboxStatus] = Number(r.n);
  return counts;
}

// ---------------------------------------------------------------------------
// Sender state, kept in project_metadata
// ---------------------------------------------------------------------------

export function getState(db: SqliteDatabase, key: string): string | null {
  const r = db.prepare('SELECT value FROM project_metadata WHERE key = ?').get(`telemetry.${key}`) as
    | { value: string }
    | undefined;
  return r?.value ?? null;
}

export function setState(db: SqliteDatabase, key: string, value: string | null): void {
  if (value === null) {
    db.prepare('DELETE FROM project_metadata WHERE key = ?').run(`telemetry.${key}`);
    return;
  }
  db.prepare(
    `INSERT INTO project_metadata (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(`telemetry.${key}`, value, Date.now());
}

// ---------------------------------------------------------------------------
// Bounds (DEVPORTAL-DOC, REQ-DEVPORTAL-011.A5)
// ---------------------------------------------------------------------------

/** Unsent events are kept up to this size … */
export const OUTBOX_MAX_UNSENT_BYTES = 50 * 1024 * 1024;
/** … or this age, whichever comes first. */
export const OUTBOX_MAX_UNSENT_AGE_MS = 30 * 24 * 3600 * 1000;
/** Settled events (sent, rejected, withheld) stay this long for `specship insights`. */
export const OUTBOX_KEEP_SETTLED_MS = 90 * 24 * 3600 * 1000;

export interface PruneResult {
  droppedUnsent: number;
  removedSettled: number;
}

/**
 * Apply the outbox bounds: drop unsent events older than 30 days, then the
 * oldest unsent ones while the unsent total is over 50 MB, counting every
 * drop in the sender state (`dropped`); remove settled events older than 90
 * days. Bounds are parameters so tests can use small ones.
 */
export function pruneOutbox(
  db: SqliteDatabase,
  now = Date.now(),
  bounds: { maxUnsentBytes?: number; maxUnsentAgeMs?: number; keepSettledMs?: number } = {},
): PruneResult {
  const maxBytes = bounds.maxUnsentBytes ?? OUTBOX_MAX_UNSENT_BYTES;
  const maxAge = bounds.maxUnsentAgeMs ?? OUTBOX_MAX_UNSENT_AGE_MS;
  const keepSettled = bounds.keepSettledMs ?? OUTBOX_KEEP_SETTLED_MS;
  let dropped = 0;
  db.transaction(() => {
    dropped += Number(
      db.prepare("DELETE FROM telemetry_outbox WHERE status = 'pending' AND created_at < ?").run(now - maxAge).changes ?? 0,
    );
    let total = Number(
      (db.prepare("SELECT COALESCE(SUM(LENGTH(envelope)), 0) AS b FROM telemetry_outbox WHERE status = 'pending'").get() as { b: number }).b,
    );
    if (total > maxBytes) {
      const rows = db
        .prepare("SELECT event_id, LENGTH(envelope) AS b FROM telemetry_outbox WHERE status = 'pending' ORDER BY created_at, event_id")
        .all() as Array<{ event_id: string; b: number }>;
      const del = db.prepare('DELETE FROM telemetry_outbox WHERE event_id = ?');
      for (const r of rows) {
        if (total <= maxBytes) break;
        del.run(r.event_id);
        total -= Number(r.b);
        dropped++;
      }
    }
  })();
  const removed = Number(
    db.prepare("DELETE FROM telemetry_outbox WHERE status != 'pending' AND created_at < ?").run(now - keepSettled).changes ?? 0,
  );
  if (dropped > 0) setState(db, 'dropped', String(Number(getState(db, 'dropped') ?? 0) + dropped));
  return { droppedUnsent: dropped, removedSettled: removed };
}

/** Events dropped by the bounds so far (REQ-DEVPORTAL-011.A5). */
export function droppedCount(db: SqliteDatabase): number {
  return Number(getState(db, 'dropped') ?? 0);
}
