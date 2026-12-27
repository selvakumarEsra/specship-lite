/**
 * Reference telemetry backend (TELEM-DOC, REQ-TELEM-008).
 *
 * The first backend: `node:http` + `node:sqlite`, one append-only events table.
 * It implements the protocol the sender speaks — `GET /v1/policy` and
 * `POST /v1/events` (gzip NDJSON, per-event results, idempotent on
 * `event_id`) — and is what the tests run against as a real local server.
 * It serves plain HTTP; a production deployment terminates TLS in front of it.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { gunzipSync } from 'zlib';
import type { AddressInfo } from 'net';
import { createDatabase, type SqliteDatabase } from '../db/sqlite-adapter';
import { MAX_BATCH_BYTES, MAX_BATCH_EVENTS, parsePolicy, type TelemetryPolicy } from './policy';
import {
  ENVELOPE_FIELDS,
  TELEMETRY_SCHEMAS,
  acceptedMajors,
  isPlainObject,
  parseSchemaId,
  sanitizePayload,
  type SchemaFields,
} from './schemas';

export interface BackendIdentity {
  kind: 'developer' | 'service';
  subject: string;
}

/** Schema name → major → fields. */
export type BackendSchemaRegistry = Record<string, Record<number, SchemaFields>>;

export interface TelemetryBackendOptions {
  port?: number;
  host?: string;
  /** SQLite file; `:memory:` for a throwaway store. */
  dbPath: string;
  /** Bearer token → identity. */
  tokens: Record<string, BackendIdentity>;
  policy?: Partial<TelemetryPolicy>;
  /** Defaults to the published schemas. */
  schemas?: BackendSchemaRegistry;
}

export interface StoredEvent {
  event_id: string;
  schema: string;
  occurred_at: string;
  repo: string | null;
  team: string | null;
  developer: string | null;
  run_id: string | null;
  payload: Record<string, unknown>;
  submitter_kind: string;
  submitter: string;
  received_at: string;
}

export interface TelemetryBackend {
  url: string;
  port: number;
  close(): Promise<void>;
  listEvents(filter?: { runId?: string; schema?: string }): StoredEvent[];
  count(): number;
}

interface EventResult {
  event_id: string | null;
  status: 'accepted' | 'duplicate' | 'rejected';
  reason?: string;
}

export function defaultSchemaRegistry(): BackendSchemaRegistry {
  const reg: BackendSchemaRegistry = {};
  for (const [name, s] of Object.entries(TELEMETRY_SCHEMAS)) reg[name] = { [s.major]: s.fields };
  return reg;
}

const DDL = `
CREATE TABLE IF NOT EXISTS events (
    event_id        TEXT PRIMARY KEY,
    schema          TEXT NOT NULL,
    occurred_at     TEXT NOT NULL,
    repo            TEXT,
    team            TEXT,
    developer       TEXT,
    run_id          TEXT,
    payload         TEXT NOT NULL,
    submitter_kind  TEXT NOT NULL,
    submitter       TEXT NOT NULL,
    received_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id);
CREATE INDEX IF NOT EXISTS idx_events_schema ON events(schema, occurred_at);
`;

const MAX_RAW_BODY = 8 * 1024 * 1024;

function readBody(req: http.IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_RAW_BODY) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

/** Validate and store one NDJSON line (REQ-TELEM-008.A2/A3). */
function ingestLine(
  db: SqliteDatabase,
  line: string,
  who: BackendIdentity,
  schemas: BackendSchemaRegistry,
): EventResult {
  let ev: unknown;
  try {
    ev = JSON.parse(line);
  } catch {
    return { event_id: null, status: 'rejected', reason: 'invalid-json' };
  }
  if (!isPlainObject(ev)) return { event_id: null, status: 'rejected', reason: 'not-an-object' };
  const id = typeof ev.event_id === 'string' && ev.event_id ? ev.event_id : null;
  const missing = ENVELOPE_FIELDS.filter((f) => !(f in ev));
  if (missing.length) return { event_id: id, status: 'rejected', reason: `missing-envelope-field: ${missing.join(', ')}` };
  if (!id) return { event_id: null, status: 'rejected', reason: 'invalid-event-id' };
  if (typeof ev.schema !== 'string' || typeof ev.occurred_at !== 'string' || !isPlainObject(ev.payload)) {
    return { event_id: id, status: 'rejected', reason: 'invalid-envelope' };
  }
  const parsed = parseSchemaId(ev.schema);
  const majors = parsed ? schemas[parsed.name] : undefined;
  if (!parsed || !majors) return { event_id: id, status: 'rejected', reason: 'unsupported-schema' };
  const current = Math.max(...Object.keys(majors).map(Number));
  const fields = acceptedMajors(current).includes(parsed.major) ? majors[parsed.major] : undefined;
  if (!fields) return { event_id: id, status: 'rejected', reason: 'unsupported-schema' };
  const { payload } = sanitizePayload(fields, ev.payload);
  const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const r = db
    .prepare(
      `INSERT OR IGNORE INTO events
         (event_id, schema, occurred_at, repo, team, developer, run_id, payload, submitter_kind, submitter, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      ev.schema,
      ev.occurred_at,
      strOrNull(ev.repo),
      strOrNull(ev.team),
      strOrNull(ev.developer),
      strOrNull(ev.run_id),
      JSON.stringify(payload),
      who.kind,
      who.subject,
      new Date().toISOString(),
    );
  return { event_id: id, status: r.changes > 0 ? 'accepted' : 'duplicate' };
}

export function startTelemetryBackend(opts: TelemetryBackendOptions): Promise<TelemetryBackend> {
  if (opts.dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(opts.dbPath)), { recursive: true });
  const { db } = createDatabase(opts.dbPath);
  db.exec(DDL);
  const policy = parsePolicy({ level: 'individual', ...(opts.policy ?? {}) });
  const schemas = opts.schemas ?? defaultSchemaRegistry();

  const authenticate = (req: http.IncomingMessage): BackendIdentity | null => {
    const h = req.headers.authorization ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(h);
    if (!m) return null;
    return Object.prototype.hasOwnProperty.call(opts.tokens, m[1]!) ? opts.tokens[m[1]!]! : null;
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://backend');
      const who = authenticate(req);
      if (!who) return send(res, 401, { error: 'unauthorized' });

      if (req.method === 'GET' && url.pathname === '/v1/policy') {
        return send(res, 200, policy);
      }
      if (req.method === 'POST' && url.pathname === '/v1/events') {
        const raw = await readBody(req);
        if (!raw) return send(res, 413, { error: 'batch too large' });
        let body: Buffer;
        try {
          body = /gzip/i.test(String(req.headers['content-encoding'] ?? ''))
            ? gunzipSync(raw, { maxOutputLength: MAX_BATCH_BYTES + 1 })
            : raw;
        } catch {
          return send(res, 400, { error: 'body is not valid gzip, or decompresses past the 1 MB batch limit' });
        }
        if (body.length > MAX_BATCH_BYTES) return send(res, 413, { error: 'batch over 1 MB' });
        const lines = body.toString('utf-8').split('\n').filter((l) => l.trim());
        if (lines.length > MAX_BATCH_EVENTS) return send(res, 413, { error: `batch over ${MAX_BATCH_EVENTS} events` });
        const results = db.transaction(() => lines.map((l) => ingestLine(db, l, who, schemas)))();
        const n = (s: EventResult['status']): number => results.filter((r) => r.status === s).length;
        return send(res, 200, { results, accepted: n('accepted'), duplicates: n('duplicate'), rejected: n('rejected') });
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, 500, { error: e instanceof Error ? e.message : 'internal error' });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      const host = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address;
      resolve({
        url: `http://${host}:${addr.port}`,
        port: addr.port,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections?.();
            server.close(() => {
              try {
                db.close();
              } catch {
                /* already closed */
              }
              done();
            });
          }),
        listEvents: (filter = {}) => {
          const where: string[] = [];
          const params: string[] = [];
          if (filter.runId) {
            where.push('run_id = ?');
            params.push(filter.runId);
          }
          if (filter.schema) {
            where.push('schema = ?');
            params.push(filter.schema);
          }
          const rows = db
            .prepare(`SELECT * FROM events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY received_at, event_id`)
            .all(...params) as Array<Omit<StoredEvent, 'payload'> & { payload: string }>;
          return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) as Record<string, unknown> }));
        },
        count: () => Number((db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n),
      });
    });
  });
}

/** Read a tokens file: `{ "<token>": { "kind": "developer"|"service", "subject": "…" } }`. */
export function loadBackendTokens(file: string): Record<string, BackendIdentity> {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown;
  if (!isPlainObject(parsed)) throw new Error(`${file} is not a JSON object of token → identity.`);
  const out: Record<string, BackendIdentity> = {};
  for (const [tok, v] of Object.entries(parsed)) {
    const o = v as Partial<BackendIdentity>;
    if ((o?.kind !== 'developer' && o?.kind !== 'service') || typeof o.subject !== 'string') {
      throw new Error(`${file}: each token needs { "kind": "developer" | "service", "subject": "<id>" }.`);
    }
    out[tok] = { kind: o.kind, subject: o.subject };
  }
  return out;
}
