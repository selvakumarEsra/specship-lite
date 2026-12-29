/**
 * The telemetry sender (TELEM-DOC, REQ-TELEM-004/005). The MCP server and the
 * headless `specship telemetry flush` both run this one function.
 *
 * A flush reads the central policy, applies the level, batches the pending
 * events (gzip NDJSON, at most 500 events / 1 MB), and posts them. The backend
 * answers per event: accepted and duplicate events are marked sent and written
 * to the local audit log; a rejected event keeps its reason and is never
 * retried. A network error, 429 or 5xx keeps everything pending and backs off.
 */

import * as fs from 'fs';
import * as path from 'path';
import { gzipSync } from 'zlib';
import type { SqliteDatabase } from '../db/sqlite-adapter';
import { getSpecShipDir } from '../directory';
import { redactToken, validateEndpoint, type TelemetryConfig, collectionEnabled } from './config';
import {
  getState,
  markAttemptFailed,
  markRejected,
  markSent,
  markWithheld,
  outboxCounts,
  pendingEvents,
  setState,
} from './outbox';
import { effectivePolicy, parsePolicy, type TelemetryPolicy } from './policy';
import { telemetryRequest, TelemetryNetworkError, type TelemetryHttpResponse } from './http';
import { batchBody, buildBatches, toWireLine, type WireItem } from './wire';

export type FlushFailure = 'not-configured' | 'collection-off' | 'backoff' | 'network' | 'auth' | 'server' | 'redirect' | 'protocol';

export interface FlushResult {
  ok: boolean;
  sent: number;
  duplicates: number;
  rejected: number;
  withheld: number;
  pending: number;
  batches: number;
  level?: TelemetryPolicy['level'];
  failure?: FlushFailure;
  error?: string;
  /** When the next automatic flush may try again (ISO), after a failure. */
  retryAt?: string;
}

export interface FlushOptions {
  db: SqliteDatabase;
  projectRoot: string;
  config: TelemetryConfig | null;
  /** Explicit flush (CLI, MCP tool): ignore the backoff window. */
  force?: boolean;
  now?: () => number;
}

const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 3_600_000;

export function auditLogPath(projectRoot: string): string {
  return path.join(getSpecShipDir(projectRoot), 'telemetry-sent.jsonl');
}

function parseRetryAfter(v: string | string[] | undefined, now: number): number | null {
  const s = Array.isArray(v) ? v[0] : v;
  if (!s) return null;
  if (/^\d+$/.test(s.trim())) return Number(s.trim()) * 1000;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : Math.max(0, t - now);
}

class FlushStop extends Error {
  constructor(public failure: FlushFailure, message: string, public retryAfterMs: number | null = null) {
    super(message);
  }
}

function authHeaders(config: TelemetryConfig): Record<string, string> {
  return { Authorization: `Bearer ${config.token}`, Accept: 'application/json' };
}

/** Classify a non-2xx response into a stop (or return for 2xx). */
function checkResponse(res: TelemetryHttpResponse, host: string, now: number): void {
  if (res.status >= 200 && res.status < 300) return;
  if (res.status >= 300 && res.status < 400) {
    throw new FlushStop('redirect', `${host} answered with a redirect (${res.status}); refusing to follow it.`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new FlushStop('auth', `${host} refused the telemetry token (HTTP ${res.status}). Run "specship telemetry configure".`);
  }
  if (res.status === 429 || res.status >= 500) {
    throw new FlushStop('server', `${host} answered HTTP ${res.status}; events stay queued.`, parseRetryAfter(res.headers['retry-after'], now));
  }
  throw new FlushStop('protocol', `${host} answered HTTP ${res.status}; events stay queued.`);
}

/** Fetch and cache the central policy (REQ-TELEM-004). */
export async function fetchPolicy(config: TelemetryConfig, db: SqliteDatabase | null, now = Date.now()): Promise<TelemetryPolicy> {
  const base = validateEndpoint(config.endpoint);
  const url = new URL(`${config.endpoint}/v1/policy`);
  let res: TelemetryHttpResponse;
  try {
    res = await telemetryRequest(url, {
      method: 'GET',
      headers: authHeaders(config),
      caCertPath: config.caCertPath,
      insecureTls: config.insecureTls,
    });
  } catch (e) {
    throw new FlushStop('network', e instanceof Error ? e.message : String(e));
  }
  checkResponse(res, base.host, now);
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.text);
  } catch {
    throw new FlushStop('protocol', `${base.host} returned a policy that is not JSON.`);
  }
  const policy = parsePolicy(parsed);
  if (db) setState(db, 'policy', JSON.stringify({ ...policy, fetched_at: new Date(now).toISOString() }));
  return policy;
}

/** The last policy this store fetched, or null. */
export function cachedPolicy(db: SqliteDatabase): (TelemetryPolicy & { fetched_at?: string }) | null {
  const raw = getState(db, 'policy');
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    return { ...parsePolicy(o), fetched_at: typeof o.fetched_at === 'string' ? o.fetched_at : undefined };
  } catch {
    return null;
  }
}

function appendAudit(projectRoot: string, lines: object[]): void {
  if (lines.length === 0) return;
  const file = auditLogPath(projectRoot);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
  } catch {
    /* the audit log is best-effort; delivery state lives in the outbox */
  }
}

interface EventResult {
  event_id?: unknown;
  status?: unknown;
  reason?: unknown;
}

export async function flushOutbox(opts: FlushOptions): Promise<FlushResult> {
  const { db, projectRoot, config } = opts;
  const now = opts.now ?? Date.now;
  const result: FlushResult = { ok: false, sent: 0, duplicates: 0, rejected: 0, withheld: 0, pending: 0, batches: 0 };
  const finish = (): FlushResult => {
    result.pending = outboxCounts(db).pending;
    if (config) {
      result.error = result.error ? redactToken(result.error, config.token) : undefined;
    }
    return result;
  };

  // Collection off (REQ-COLLECT-001): queued events wait, unsent, until it is back on.
  if (!collectionEnabled()) {
    result.ok = true;
    result.failure = 'collection-off';
    result.error = 'Telemetry collection is off; nothing is sent. The developer turns it on with "specship telemetry collect on".';
    return finish();
  }

  if (!config) {
    result.failure = 'not-configured';
    result.error = 'Telemetry is not configured (no endpoint). Run "specship telemetry configure".';
    return finish();
  }

  const nextAt = Number(getState(db, 'next_attempt_at') ?? 0);
  if (!opts.force && nextAt > now()) {
    result.failure = 'backoff';
    result.retryAt = new Date(nextAt).toISOString();
    result.error = `Backing off after a failed send; next try at ${result.retryAt}.`;
    return finish();
  }

  const host = validateEndpoint(config.endpoint).host;
  try {
    const central = await fetchPolicy(config, db, now());
    const policy = effectivePolicy(central, config.localLevel);
    result.level = policy.level;
    const pending = pendingEvents(db);

    if (policy.level === 'off') {
      markWithheld(db, pending.map((p) => p.eventId));
      result.withheld = pending.length;
      result.ok = true;
      recordSuccess(db, now());
      return finish();
    }

    const items: WireItem[] = [];
    const notSent: string[] = [];
    for (const row of pending) {
      const line = toWireLine(row.envelope, policy, config);
      if (line) items.push({ eventId: row.eventId, line });
      else notSent.push(row.eventId);
    }
    // Events the policy does not let out (session text at `team`, or with text off) are withheld for good.
    if (notSent.length) {
      markWithheld(db, notSent);
      result.withheld += notSent.length;
    }
    const { batches, oversize } = buildBatches(items, policy);
    for (const o of oversize) {
      markRejected(db, o.eventId, 'too-large: one event exceeds the batch byte limit');
      result.rejected++;
    }

    const url = new URL(`${config.endpoint}/v1/events`);
    for (const batch of batches) {
      const body = gzipSync(Buffer.from(batchBody(batch), 'utf-8'));
      let res: TelemetryHttpResponse;
      try {
        res = await telemetryRequest(url, {
          method: 'POST',
          headers: {
            ...authHeaders(config),
            'Content-Type': 'application/x-ndjson',
            'Content-Encoding': 'gzip',
          },
          body,
          caCertPath: config.caCertPath,
          insecureTls: config.insecureTls,
        });
      } catch (e) {
        markAttemptFailed(db, batch.map((b) => b.eventId), 'network');
        throw new FlushStop('network', e instanceof Error ? e.message : String(e));
      }
      try {
        checkResponse(res, host, now());
      } catch (e) {
        markAttemptFailed(db, batch.map((b) => b.eventId), e instanceof FlushStop ? e.failure : 'error');
        throw e;
      }
      let results: EventResult[];
      try {
        const parsed = JSON.parse(res.text) as { results?: EventResult[] };
        if (!Array.isArray(parsed.results)) throw new Error('no results');
        results = parsed.results;
      } catch {
        throw new FlushStop('protocol', `${host} answered without per-event results; events stay queued.`);
      }
      result.batches++;
      const byId = new Map(batch.map((b) => [b.eventId, b]));
      const sent: string[] = [];
      const audit: object[] = [];
      const sentAt = now();
      for (const r of results) {
        if (typeof r.event_id !== 'string' || !byId.has(r.event_id)) continue;
        const item = byId.get(r.event_id)!;
        byId.delete(r.event_id);
        if (r.status === 'accepted' || r.status === 'duplicate') {
          sent.push(r.event_id);
          if (r.status === 'accepted') result.sent++;
          else result.duplicates++;
          const w = JSON.parse(item.line) as { schema: string; run_id: string | null };
          audit.push({
            sent_at: new Date(sentAt).toISOString(),
            event_id: r.event_id,
            schema: w.schema,
            run_id: w.run_id,
            outcome: r.status,
            host,
            level: policy.level,
          });
        } else {
          markRejected(db, r.event_id, typeof r.reason === 'string' ? r.reason : 'rejected');
          result.rejected++;
        }
      }
      markSent(db, sent, sentAt);
      appendAudit(projectRoot, audit);
      // Events the backend did not mention stay pending for the next flush.
      if (byId.size) markAttemptFailed(db, [...byId.keys()], 'no result from backend');
    }
    result.ok = true;
    recordSuccess(db, now());
    return finish();
  } catch (e) {
    if (!(e instanceof FlushStop)) {
      if (e instanceof TelemetryNetworkError) {
        e = new FlushStop('network', e.message);
      } else {
        throw e;
      }
    }
    const stop = e as FlushStop;
    result.failure = stop.failure;
    result.error = stop.message;
    const failures = Number(getState(db, 'failures') ?? 0) + 1;
    setState(db, 'failures', String(failures));
    const delay = stop.retryAfterMs ?? Math.min(BASE_BACKOFF_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);
    const retryAt = now() + delay;
    setState(db, 'next_attempt_at', String(retryAt));
    setState(db, 'last_error', redactToken(stop.message, config.token));
    result.retryAt = new Date(retryAt).toISOString();
    return finish();
  }
}

function recordSuccess(db: SqliteDatabase, at: number): void {
  setState(db, 'last_success_at', new Date(at).toISOString());
  setState(db, 'failures', null);
  setState(db, 'next_attempt_at', null);
  setState(db, 'last_error', null);
}
