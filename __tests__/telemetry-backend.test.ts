/**
 * TELEM-DOC — the reference backend (REQ-TELEM-008), exercised over real HTTP.
 */
import { gzipSync } from 'zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultSchemaRegistry, startTelemetryBackend, type TelemetryBackend } from '../src/telemetry/backend';
import { schemaFields } from '../src/telemetry/schemas';

let backend: TelemetryBackend | null = null;
afterEach(async () => {
  await backend?.close();
  backend = null;
});

const TOKENS = {
  'dev-token': { kind: 'developer' as const, subject: 'sso|alice' },
  'ci-token': { kind: 'service' as const, subject: 'jenkins-payments' },
};

function envelope(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'specship.stage/1',
    event_id: `e-${Math.random().toString(36).slice(2)}`,
    occurred_at: new Date().toISOString(),
    repo: 'payments-core',
    team: 'payments',
    developer: 'sso|alice',
    run_id: 'run-1',
    payload: { stage: 'verify', status: 'completed' },
    ...over,
  };
}

async function post(token: string | null, events: unknown[], gzip = true): Promise<{ status: number; body: any }> {
  const ndjson = Buffer.from(events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const res = await fetch(`${backend!.url}/v1/events`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/x-ndjson',
      ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    },
    body: gzip ? gzipSync(ndjson) : ndjson,
  });
  return { status: res.status, body: await res.json() };
}

async function reqTelem008A1(): Promise<void> {
  backend = await startTelemetryBackend({ dbPath: ':memory:', tokens: TOKENS, policy: { level: 'team', max_batch_events: 100 } });
  expect((await fetch(`${backend.url}/v1/policy`)).status).toBe(401);
  expect((await fetch(`${backend.url}/v1/policy`, { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
  expect((await post(null, [envelope()])).status).toBe(401);
  const policy = await (await fetch(`${backend.url}/v1/policy`, { headers: { Authorization: 'Bearer dev-token' } })).json();
  expect(policy).toMatchObject({ level: 'team', max_batch_events: 100, max_batch_bytes: 1_048_576 });

  const a = envelope();
  const b = envelope({ developer: null });
  expect((await post('dev-token', [a])).body.accepted).toBe(1);
  expect((await post('ci-token', [b], false)).body.accepted).toBe(1);
  const stored = backend.listEvents();
  expect(stored.find((e) => e.event_id === a.event_id)).toMatchObject({ submitter_kind: 'developer', submitter: 'sso|alice' });
  expect(stored.find((e) => e.event_id === b.event_id)).toMatchObject({ submitter_kind: 'service', submitter: 'jenkins-payments' });
}

async function reqTelem008A2(): Promise<void> {
  backend = await startTelemetryBackend({ dbPath: ':memory:', tokens: TOKENS });
  const e = envelope({ payload: { stage: 'verify', stdout: 'leaked', nested: { x: 1 } } });
  const first = await post('dev-token', [e]);
  expect(first.body.results).toEqual([{ event_id: e.event_id, status: 'accepted' }]);
  const again = await post('dev-token', [e, e]);
  expect(again.body.results.map((r: any) => r.status)).toEqual(['duplicate', 'duplicate']);
  expect(backend.count()).toBe(1);
  expect(backend.listEvents()[0]!.payload).toEqual({ stage: 'verify' });
}

async function reqTelem008A3(): Promise<void> {
  // A registry where specship.stage is at major 3: 3 and 2 are accepted, 1 is not.
  const reg = defaultSchemaRegistry();
  const stage = schemaFields('specship.stage/1')!;
  reg['specship.stage'] = { 1: stage, 2: stage, 3: stage };
  backend = await startTelemetryBackend({ dbPath: ':memory:', tokens: TOKENS, schemas: reg });
  const ok3 = envelope({ schema: 'specship.stage/3' });
  const ok2 = envelope({ schema: 'specship.stage/2' });
  const old1 = envelope({ schema: 'specship.stage/1' });
  const future = envelope({ schema: 'specship.stage/4' });
  const unknown = envelope({ schema: 'specship.billing/1' });
  const noRun = envelope();
  delete noRun.run_id;
  const res = await post('ci-token', [ok3, old1, ok2, future, unknown, noRun]);
  expect(res.status).toBe(200);
  expect(res.body.results).toEqual([
    { event_id: ok3.event_id, status: 'accepted' },
    { event_id: old1.event_id, status: 'rejected', reason: 'unsupported-schema' },
    { event_id: ok2.event_id, status: 'accepted' },
    { event_id: future.event_id, status: 'rejected', reason: 'unsupported-schema' },
    { event_id: unknown.event_id, status: 'rejected', reason: 'unsupported-schema' },
    { event_id: noRun.event_id, status: 'rejected', reason: 'missing-envelope-field: run_id' },
  ]);
  expect(backend.count()).toBe(2);
  // With the published registry (major 1 current), /1 is accepted.
  await backend.close();
  backend = await startTelemetryBackend({ dbPath: ':memory:', tokens: TOKENS });
  expect((await post('ci-token', [envelope()])).body.accepted).toBe(1);
}

describe('reference backend (REQ-TELEM-008)', () => {
  it('REQ-TELEM-008.A1: bearer tokens gate both endpoints and each event records who sent it', reqTelem008A1);
  it('REQ-TELEM-008.A2: a stored event id is a duplicate and unknown payload fields are dropped', reqTelem008A2);
  it('REQ-TELEM-008.A3: current and previous majors are accepted; others and bad envelopes are rejected per event', reqTelem008A3);
});
