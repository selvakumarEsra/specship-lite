/**
 * TELEM-DOC — the local outbox (REQ-TELEM-001) and the client-side schema
 * allowlist / privacy rules (REQ-TELEM-002).
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseConnection, getDatabasePath } from '../src/db';
import { CURRENT_SCHEMA_VERSION } from '../src/db/migrations';
import { clearIdentityCache } from '../src/telemetry/identity';
import { emitEvent, TelemetryEmitError } from '../src/telemetry/emit';
import { allEvents, enqueueEvent, getEvent, markSent, outboxCounts } from '../src/telemetry/outbox';
import { TELEMETRY_SCHEMAS, allFieldNames, sanitizePayload, schemaFields, type FieldType, type SchemaFields } from '../src/telemetry/schemas';
import { saveTelemetryConfig } from '../src/telemetry/config';
import { acceptingHandler, isolateTelemetryEnv, makeProject, startStub } from './helpers/telemetry-fixtures';

let project: ReturnType<typeof makeProject>;
let env: ReturnType<typeof isolateTelemetryEnv>;
beforeEach(() => {
  env = isolateTelemetryEnv();
  project = makeProject();
});
afterEach(() => {
  project.cleanup();
  env.restore();
});

async function reqTelem001A1(): Promise<void> {
  const stub = await startStub(acceptingHandler());
  try {
    saveTelemetryConfig({ endpoint: stub.url, token: 'tok-a1', team: 'payments', developer: 'sso|alice' });
    const db = project.conn.getDb();
    const r = emitEvent(db, project.dir, {
      schema: 'specship.stage/1',
      payload: { workflow: 'spec-implement', stage: 'verify', status: 'completed', duration_ms: 1200 },
      runId: 'run-1',
    });
    const rows = allEvents(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('pending');
    const e = rows[0]!.envelope;
    expect(Object.keys(e).sort()).toEqual(
      // TELEM-DOC's eight fields plus the five DEVPORTAL-DOC adds (REQ-DEVPORTAL-001).
      ['developer', 'event_id', 'occurred_at', 'payload', 'repo', 'run_id', 'schema', 'team',
        'branch', 'session_id', 'host', 'specship_version', 'source'].sort(),
    );
    expect(e.event_id).toBe(r.envelope.event_id);
    expect(e.event_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Date(e.occurred_at).toISOString()).toBe(e.occurred_at);
    expect(e).toMatchObject({ schema: 'specship.stage/1', run_id: 'run-1', team: 'payments', developer: 'sso|alice' });
    expect(e.repo).toBe(path.basename(project.dir));
    // A second emit gets a fresh id.
    const r2 = emitEvent(db, project.dir, { schema: 'specship.stage/1', payload: {} });
    expect(r2.envelope.event_id).not.toBe(e.event_id);
    // Nothing left the machine.
    expect(stub.requests).toHaveLength(0);
  } finally {
    await stub.close();
  }
}

function reqTelem001A2(): void {
  const db = project.conn.getDb();
  expect(outboxCounts(db)).toEqual({ pending: 0, sent: 0, rejected: 0, withheld: 0 });
  // Roll the store back to the previous schema version, with data in it.
  db.exec('DROP TABLE telemetry_outbox');
  db.prepare('DELETE FROM schema_versions WHERE version >= ?').run(CURRENT_SCHEMA_VERSION);
  db.prepare('INSERT OR REPLACE INTO schema_versions (version, applied_at, description) VALUES (?, ?, ?)').run(
    CURRENT_SCHEMA_VERSION - 1,
    Date.now(),
    'previous',
  );
  db.prepare("INSERT INTO project_metadata (key, value, updated_at) VALUES ('keep.me', 'yes', 1)").run();
  project.conn.close();
  const reopened = DatabaseConnection.open(getDatabasePath(project.dir));
  try {
    const rdb = reopened.getDb();
    expect(outboxCounts(rdb).pending).toBe(0);
    expect((rdb.prepare("SELECT value FROM project_metadata WHERE key = 'keep.me'").get() as { value: string }).value).toBe('yes');
    emitEvent(rdb, project.dir, { schema: 'specship.commit/1', payload: { files_changed: 2 } });
    expect(outboxCounts(rdb).pending).toBe(1);
  } finally {
    reopened.close();
  }
  project.conn = DatabaseConnection.open(getDatabasePath(project.dir));
}

function reqTelem001A3(): void {
  const db = project.conn.getDb();
  const base = { schema: 'specship.stage/1', occurred_at: new Date().toISOString(), repo: 'r', team: null, developer: null, run_id: 'r1' };
  expect(enqueueEvent(db, { ...base, event_id: 'e-1', payload: { attempts: 1 } })).toBe('inserted');
  expect(enqueueEvent(db, { ...base, event_id: 'e-1', payload: { attempts: 2 } })).toBe('replaced');
  expect(allEvents(db)).toHaveLength(1);
  expect(getEvent(db, 'e-1')!.envelope.payload).toEqual({ attempts: 2 });
  markSent(db, ['e-1']);
  expect(enqueueEvent(db, { ...base, event_id: 'e-1', payload: { attempts: 3 } })).toBe('kept');
  expect(allEvents(db)).toHaveLength(1);
  expect(getEvent(db, 'e-1')!.envelope.payload).toEqual({ attempts: 2 });
  expect(getEvent(db, 'e-1')!.status).toBe('sent');
}

function reqTelem001A4(): void {
  const db = project.conn.getDb();
  expect(() => emitEvent(db, project.dir, { schema: 'specship.secret/1', payload: {} })).toThrow(TelemetryEmitError);
  expect(() => emitEvent(db, project.dir, { schema: 'specship.stage/9', payload: {} })).toThrow(/not a published telemetry schema/);
  expect(() => emitEvent(db, project.dir, { schema: 'specship.stage/1', payload: [1, 2] })).toThrow(/JSON object/);
  expect(() => emitEvent(db, project.dir, { schema: 'specship.stage/1', payload: 'text' })).toThrow(/JSON object/);
  expect(allEvents(db)).toHaveLength(0);
}

function reqTelem002A1(): void {
  const db = project.conn.getDb();
  const r = emitEvent(db, project.dir, {
    schema: 'specship.quality/1',
    payload: {
      run_id: 'r1',
      prompt: 'please do X with secret Y',
      spec: { criteria: 4, author_notes: 'private' },
      stages: [{ id: 'verify', status: 'completed', stdout: 'secret output' }],
    },
  });
  expect(r.dropped.sort()).toEqual(['prompt', 'spec.author_notes', 'stages[0].stdout'].sort());
  const stored = allEvents(db)[0]!.envelope.payload;
  expect(stored).toEqual({ run_id: 'r1', spec: { criteria: 4 }, stages: [{ id: 'verify', status: 'completed' }] });
  // The dropped list names paths, never values.
  expect(r.dropped.join(' ')).not.toMatch(/secret|private/);
}

function reqTelem002A2(): void {
  const fields = schemaFields('specship.stage/1')!;
  const { payload, dropped } = sanitizePayload(fields, {
    workflow: 'x'.repeat(257),
    stage: 'x'.repeat(256),
    duration_ms: '1200',
    attempts: 1.5,
    status: 'exploded',
    kind: 42,
  });
  expect(payload).toEqual({ stage: 'x'.repeat(256) });
  expect(dropped.sort()).toEqual(['attempts', 'duration_ms', 'kind', 'status', 'workflow']);
}

function reqTelem002A3(): void {
  // Only a string can carry text, so every string-typed field is checked by name.
  const forbidden = /prompt|response|thinking|source|code|content|diff|message|input|text|body|counterexample$/i;
  const stringFields = (fields: SchemaFields): string[] => {
    const out: string[] = [];
    const visit = (name: string, t: FieldType): void => {
      if (t === 'string') out.push(name);
      else if (typeof t === 'object' && 'object' in t) for (const [k, v] of Object.entries(t.object)) visit(k, v);
      else if (typeof t === 'object' && 'array' in t) visit(name, t.array);
      else if (typeof t === 'object' && 'map' in t) visit(name, t.map);
    };
    for (const [k, v] of Object.entries(fields)) visit(k, v);
    return out;
  };
  // Amended by REQ-DEVPORTAL-006: only specship.text/1 declares a long-text field.
  const hasText = (f: SchemaFields): boolean => Object.values(f).some((t) => t === 'text'
    || (typeof t === 'object' && 'object' in t && hasText(t.object))
    || (typeof t === 'object' && 'array' in t && t.array === 'text')
    || (typeof t === 'object' && 'map' in t && t.map === 'text'));
  expect(Object.entries(TELEMETRY_SCHEMAS).filter(([, s]) => hasText(s.fields)).map(([n]) => n)).toEqual(['specship.text']);
  for (const [name, s] of Object.entries(TELEMETRY_SCHEMAS)) {
    expect(allFieldNames(s.fields).length).toBeGreaterThan(0);
    const offenders = stringFields(s.fields).filter((f) => forbidden.test(f));
    expect(offenders, `${name} names free-text fields`).toEqual([]);
  }
  const quality = schemaFields('specship.quality/1')!;
  const props = quality.properties as { array: { object: Record<string, unknown> } };
  expect(Object.keys(props.array.object)).toContain('counterexample_hash');
  expect(Object.keys(props.array.object)).not.toContain('counterexample');
  // A counterexample value offered anyway is dropped.
  const { payload } = sanitizePayload(quality, { properties: [{ id: 'P1', counterexample: '{"iban":"DE00…"}' }] });
  expect(payload).toEqual({ properties: [{ id: 'P1' }] });
}

/** Amended by REQ-DEVPORTAL-004: a configured id wins; without one, the repository's git user.email. */
function reqTelem002A4(): void {
  execFileSync('git', ['init', '-q'], { cwd: project.dir });
  execFileSync('git', ['config', 'user.email', 'alice@corp.example'], { cwd: project.dir });
  clearIdentityCache();
  const db = project.conn.getDb();
  const noDev = emitEvent(db, project.dir, { schema: 'specship.commit/1', payload: { files_changed: 1 } });
  expect(noDev.envelope.developer).toBe('alice@corp.example');
  saveTelemetryConfig({ endpoint: 'https://metrics.corp.example', token: 't', developer: 'sso|a1b2' });
  const withDev = emitEvent(db, project.dir, { schema: 'specship.commit/1', payload: { files_changed: 1 } });
  expect(withDev.envelope.developer).toBe('sso|a1b2');
  // The email is read from git when an event is captured, never stored in the user's telemetry file.
  expect(fs.readFileSync(env.configPath, 'utf-8')).not.toContain('alice@corp.example');
}

describe('telemetry outbox (REQ-TELEM-001)', () => {
  it('REQ-TELEM-001.A1: an emit stores one pending enveloped event and sends nothing', reqTelem001A1);
  it('REQ-TELEM-001.A2: a fresh store has the outbox and an older store gains it on open', reqTelem001A2);
  it('REQ-TELEM-001.A3: re-enqueuing an event id leaves one row; a sent row is kept', reqTelem001A3);
  it('REQ-TELEM-001.A4: an unpublished schema or a non-object payload writes nothing', reqTelem001A4);
});

describe('schema allowlist and privacy (REQ-TELEM-002)', () => {
  it('REQ-TELEM-002.A1: unknown fields are dropped at any depth and named without values', reqTelem002A1);
  it('REQ-TELEM-002.A2: wrong-typed values and over-long strings are dropped', reqTelem002A2);
  it('REQ-TELEM-002.A3: no schema carries free text, and counterexamples go as a hash only', reqTelem002A3);
  it('REQ-TELEM-002.A4: the developer id is the configured id, else the git user.email (amended by REQ-DEVPORTAL-004)', reqTelem002A4);
});
