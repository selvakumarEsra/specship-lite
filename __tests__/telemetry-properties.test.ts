/**
 * TELEM-DOC properties: the allowlist (REQ-TELEM-002.P1/P2), batching and the
 * level ceiling (REQ-TELEM-004.P1–P3), and backend idempotence
 * (REQ-TELEM-008.P1). fast-check with fixed seeds so a failure reproduces.
 */
import { gzipSync } from 'zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_STRING_LENGTH,
  MAX_TEXT_LENGTH,
  TELEMETRY_SCHEMAS,
  sanitizePayload,
  type FieldType,
  type SchemaFields,
} from '../src/telemetry/schemas';
import { buildBatches } from '../src/telemetry/wire';
import { MAX_BATCH_BYTES, MAX_BATCH_EVENTS, effectivePolicy, parsePolicy } from '../src/telemetry/policy';
import { startTelemetryBackend } from '../src/telemetry/backend';
import type { TelemetryLevel } from '../src/telemetry/config';

const SCHEMA_NAMES = Object.keys(TELEMETRY_SCHEMAS);
const fieldsOf = (name: string): SchemaFields => TELEMETRY_SCHEMAS[name]!.fields;

/** Check every kept value sits at a declared path with its declared type. */
function conforms(fields: SchemaFields, value: Record<string, unknown>): boolean {
  const ok = (t: FieldType, v: unknown): boolean => {
    if (t === 'string') return typeof v === 'string' && v.length <= MAX_STRING_LENGTH;
    // The amended P1: `text` (only in specship.text/1) keeps up to 32,768 characters (REQ-DEVPORTAL-006).
    if (t === 'text') return typeof v === 'string' && v.length <= MAX_TEXT_LENGTH;
    if (t === 'number') return typeof v === 'number' && Number.isFinite(v);
    if (t === 'integer') return typeof v === 'number' && Number.isInteger(v);
    if (t === 'boolean') return typeof v === 'boolean';
    if ('enum' in t) return typeof v === 'string' && t.enum.includes(v);
    if ('object' in t) return typeof v === 'object' && v !== null && !Array.isArray(v) && conforms(t.object, v as Record<string, unknown>);
    if ('array' in t) return Array.isArray(v) && v.every((i) => ok(t.array, i));
    return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((i) => ok(t.map, i));
  };
  return Object.entries(value).every(([k, v]) => Object.prototype.hasOwnProperty.call(fields, k) && ok(fields[k]!, v));
}

/** Random JSON whose keys are drawn from the schema's names or are arbitrary. */
function looseJson(fields: SchemaFields, depth: number): fc.Arbitrary<Record<string, unknown>> {
  const names = Object.keys(fields);
  const key = fc.oneof(fc.constantFrom(...names), fc.string({ minLength: 1, maxLength: 20 }));
  const leaf = fc.oneof(
    fc.string({ maxLength: 400 }),
    // Strings either side of the 256-character bound, so the cap is exercised.
    fc.string({ minLength: 250, maxLength: 400 }),
    // And either side of the 32,768-character text bound.
    fc.constantFrom('x'.repeat(MAX_TEXT_LENGTH), 'x'.repeat(MAX_TEXT_LENGTH + 1)),
    fc.integer({ min: -1e9, max: 1e9 }),
    fc.double(),
    fc.boolean(),
    fc.constant(null),
  );
  const value: fc.Arbitrary<unknown> =
    depth <= 0
      ? leaf
      : fc.oneof(
          { weight: 3, arbitrary: leaf },
          { weight: 1, arbitrary: fc.array(fc.oneof(leaf, looseJson(fields, depth - 1)), { maxLength: 4 }) },
          { weight: 1, arbitrary: looseJson(fields, depth - 1) },
        );
  return fc.dictionary(key, value, { maxKeys: 20 });
}

/** A payload built only from declared fields with in-bound values. */
function wellTyped(t: FieldType, depth = 3): fc.Arbitrary<unknown> {
  if (t === 'string') return fc.string({ maxLength: MAX_STRING_LENGTH });
  if (t === 'text') return fc.oneof(fc.string({ maxLength: 400 }), fc.constant('y'.repeat(MAX_TEXT_LENGTH)));
  if (t === 'number') return fc.double({ noNaN: true, noDefaultInfinity: true });
  if (t === 'integer') return fc.integer({ min: -1e9, max: 1e9 });
  if (t === 'boolean') return fc.boolean();
  if ('enum' in t) return fc.constantFrom(...t.enum);
  if ('object' in t) return wellTypedObject(t.object, depth - 1);
  if ('array' in t) return fc.array(wellTyped(t.array, depth - 1), { maxLength: 5 });
  return fc.dictionary(fc.string({ minLength: 1, maxLength: 64 }), wellTyped(t.map, depth - 1), { maxKeys: 4 });
}
function wellTypedObject(fields: SchemaFields, depth = 3): fc.Arbitrary<Record<string, unknown>> {
  const rec: Record<string, fc.Arbitrary<unknown>> = {};
  for (const [k, t] of Object.entries(fields)) rec[k] = wellTyped(t, depth);
  return fc.record(rec, { requiredKeys: [] }) as fc.Arbitrary<Record<string, unknown>>;
}

function reqTelem002P1(): void {
  fc.assert(
    fc.property(
      fc.constantFrom(...SCHEMA_NAMES).chain((name) => fc.tuple(fc.constant(name), looseJson(fieldsOf(name), 4))),
      ([name, payload]) => {
        const { payload: out } = sanitizePayload(fieldsOf(name), payload);
        expect(conforms(fieldsOf(name), out)).toBe(true);
      },
    ),
    { seed: 20261228, numRuns: 300 },
  );
}

function reqTelem002P2(): void {
  fc.assert(
    fc.property(
      fc.constantFrom(...SCHEMA_NAMES).chain((name) => fc.tuple(fc.constant(name), wellTypedObject(fieldsOf(name)))),
      ([name, payload]) => {
        const r = sanitizePayload(fieldsOf(name), payload);
        expect(r.dropped).toEqual([]);
        expect(r.payload).toEqual(payload);
      },
    ),
    { seed: 20261228, numRuns: 300 },
  );
}

const itemsArb = fc
  .array(fc.integer({ min: 1, max: 300_000 }), { maxLength: 1500 })
  .map((sizes) => sizes.map((n, i) => ({ eventId: `e${i}`, line: 'x'.repeat(n) })));
const policyArb = fc.record({
  max_batch_events: fc.integer({ min: 1, max: 1000 }),
  max_batch_bytes: fc.integer({ min: 1, max: 2_000_000 }),
});

function reqTelem004P1(): void {
  fc.assert(
    fc.property(itemsArb, policyArb, (items, policy) => {
      const { batches, oversize } = buildBatches(items, policy);
      const over = new Set(oversize.map((o) => o.eventId));
      expect(batches.flat().map((b) => b.eventId)).toEqual(items.filter((i) => !over.has(i.eventId)).map((i) => i.eventId));
      const cap = Math.min(policy.max_batch_bytes, MAX_BATCH_BYTES);
      for (const o of oversize) expect(o.line.length + 1).toBeGreaterThan(cap);
    }),
    { seed: 20261228, numRuns: 60 },
  );
}

function reqTelem004P2(): void {
  fc.assert(
    fc.property(itemsArb, policyArb, (items, policy) => {
      const { batches } = buildBatches(items, policy);
      const maxEvents = Math.min(policy.max_batch_events, MAX_BATCH_EVENTS);
      const maxBytes = Math.min(policy.max_batch_bytes, MAX_BATCH_BYTES);
      for (const b of batches) {
        expect(b.length).toBeGreaterThanOrEqual(1);
        expect(b.length).toBeLessThanOrEqual(maxEvents);
        expect(b.reduce((n, i) => n + i.line.length + 1, 0)).toBeLessThanOrEqual(maxBytes);
      }
    }),
    { seed: 20261228, numRuns: 60 },
  );
}

function reqTelem004P3(): void {
  const rank: Record<TelemetryLevel, number> = { off: 0, team: 1, individual: 2 };
  const level = fc.constantFrom<TelemetryLevel>('off', 'team', 'individual');
  fc.assert(
    fc.property(level, fc.option(level, { nil: null }), (central, local) => {
      const r = effectivePolicy(parsePolicy({ level: central }), local);
      expect(rank[r.level]).toBe(Math.min(rank[central], rank[local ?? 'individual']));
    }),
    { seed: 20261228, numRuns: 100 },
  );
}

async function reqTelem008P1(): Promise<void> {
  const env = (id: string) => ({
    schema: 'specship.stage/1',
    event_id: id,
    occurred_at: '2026-12-28T00:00:00.000Z',
    repo: 'r',
    team: 't',
    developer: null,
    run_id: 'run',
    payload: { stage: 's' },
  });
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 40 }).chain((pool) =>
        fc.array(fc.array(fc.integer({ min: 0, max: pool - 1 }), { minLength: 1, maxLength: 30 }), { minLength: 1, maxLength: 5 }),
      ),
      async (batches) => {
        const backend = await startTelemetryBackend({ dbPath: ':memory:', tokens: { t: { kind: 'service', subject: 'ci' } } });
        try {
          let accepted = 0;
          for (const batch of batches) {
            const body = gzipSync(Buffer.from(batch.map((i) => JSON.stringify(env(`id-${i}`))).join('\n') + '\n'));
            const res = await fetch(`${backend.url}/v1/events`, {
              method: 'POST',
              headers: { Authorization: 'Bearer t', 'Content-Encoding': 'gzip', 'Content-Type': 'application/x-ndjson' },
              body,
            });
            accepted += ((await res.json()) as { accepted: number }).accepted;
          }
          const distinct = new Set(batches.flat()).size;
          expect(backend.count()).toBe(distinct);
          expect(accepted).toBe(distinct);
        } finally {
          await backend.close();
        }
      },
    ),
    { seed: 20261228, numRuns: 40 },
  );
}

describe('telemetry properties (TELEM-DOC)', () => {
  it('REQ-TELEM-002.P1: whatever is emitted, only declared, well-typed, bounded fields remain', reqTelem002P1);
  it('REQ-TELEM-002.P2: a well-typed payload of declared fields passes unchanged', reqTelem002P2);
  it('REQ-TELEM-004.P1: batching keeps every sendable event once, in order', reqTelem004P1, 60_000);
  it('REQ-TELEM-004.P2: no batch exceeds the policy or protocol limits, and none is empty', reqTelem004P2, 60_000);
  it('REQ-TELEM-004.P3: the effective level is the lower of central and local', reqTelem004P3);
  it('REQ-TELEM-008.P1: replayed batches store each event id exactly once', reqTelem008P1, 60_000);
});
