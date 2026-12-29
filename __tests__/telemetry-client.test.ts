/**
 * TELEM-DOC — config + credentials (REQ-TELEM-003), central policy
 * (REQ-TELEM-004) and delivery (REQ-TELEM-005). The backend is a capturing
 * local HTTP stub here; telemetry-e2e runs the reference backend.
 */
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { spawnSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TelemetryConfigError,
  resolveTelemetryConfig,
  saveTelemetryConfig,
  validateEndpoint,
} from '../src/telemetry/config';
import { auditLogPath, flushOutbox } from '../src/telemetry/client';
import { emitEvent } from '../src/telemetry/emit';
import { allEvents, getEvent, outboxCounts } from '../src/telemetry/outbox';
import { effectivePolicy, parsePolicy } from '../src/telemetry/policy';
import { buildBatches } from '../src/telemetry/wire';
import { telemetryStatus, previewLines } from '../src/telemetry/mcp-server';
import {
  BIN,
  acceptingHandler,
  cliEnv,
  deadEndpoint,
  isolateTelemetryEnv,
  json,
  makeProject,
  runCli,
  startStub,
  type Stub,
} from './helpers/telemetry-fixtures';

let project: ReturnType<typeof makeProject>;
let env: ReturnType<typeof isolateTelemetryEnv>;
const stubs: Stub[] = [];
beforeEach(() => {
  env = isolateTelemetryEnv();
  project = makeProject();
});
afterEach(async () => {
  while (stubs.length) await stubs.pop()!.close();
  project.cleanup();
  env.restore();
});

async function stub(handler: Parameters<typeof startStub>[0]): Promise<Stub> {
  const s = await startStub(handler);
  stubs.push(s);
  return s;
}

const TOKEN = 'tok-SECRET-1234567890';

function emitN(n: number, runId = 'run-1'): string[] {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    ids.push(
      emitEvent(project.conn.getDb(), project.dir, {
        schema: 'specship.stage/1',
        payload: { stage: `s${i}`, status: 'completed' },
        runId,
      }).envelope.event_id,
    );
  }
  return ids;
}

const flush = (force = true, now?: () => number) =>
  flushOutbox({ db: project.conn.getDb(), projectRoot: project.dir, config: resolveTelemetryConfig(project.dir), force, now });

const posted = (s: Stub) => s.requests.filter((r) => r.method === 'POST');
const postedLines = (s: Stub) => posted(s).flatMap((r) => r.body.split('\n').filter(Boolean).map((l) => JSON.parse(l)));

// --- REQ-TELEM-003 ----------------------------------------------------------

function reqTelem003A1(): void {
  const file = saveTelemetryConfig({ endpoint: 'https://metrics.corp.example', token: 'file-token', team: 'file-team', developer: 'sso|file' });
  expect(file).toBe(env.configPath);
  if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(resolveTelemetryConfig(project.dir)).toMatchObject({
    endpoint: 'https://metrics.corp.example',
    token: 'file-token',
    team: 'file-team',
    developer: 'sso|file',
  });
  process.env.SPECSHIP_TELEMETRY_ENDPOINT = 'https://other.corp.example/';
  process.env.SPECSHIP_TELEMETRY_TOKEN = 'env-token';
  process.env.SPECSHIP_TELEMETRY_TEAM = 'env-team';
  process.env.SPECSHIP_TELEMETRY_DEVELOPER = 'sso|env';
  expect(resolveTelemetryConfig(project.dir)).toMatchObject({
    endpoint: 'https://other.corp.example',
    token: 'env-token',
    team: 'env-team',
    developer: 'sso|env',
  });
  // Env alone is enough (Jenkins): no file at all.
  fs.rmSync(file);
  expect(resolveTelemetryConfig(project.dir)?.token).toBe('env-token');

  // The CLI writes the moved file 0600 and never echoes the token.
  const moved = path.join(path.dirname(env.configPath), 'elsewhere.json');
  const r = spawnSync(process.execPath, [BIN, 'telemetry', 'configure', '--endpoint', 'https://m.corp.example', '--token-stdin', '--team', 't'], {
    input: `${TOKEN}\n`,
    encoding: 'utf-8',
    env: cliEnv({ SPECSHIP_TELEMETRY_CONFIG: moved }),
  });
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout + r.stderr).not.toContain(TOKEN);
  expect(JSON.parse(fs.readFileSync(moved, 'utf-8')).token).toBe(TOKEN);
  if (process.platform !== 'win32') expect(fs.statSync(moved).mode & 0o777).toBe(0o600);
}

async function reqTelem003A2(): Promise<void> {
  fs.writeFileSync(path.join(project.dir, 'specship.config.json'), JSON.stringify({ telemetry: { token: TOKEN } }));
  saveTelemetryConfig({ endpoint: 'https://metrics.corp.example', token: 'x' });
  let err: unknown;
  try {
    resolveTelemetryConfig(project.dir);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(TelemetryConfigError);
  expect((err as Error).message).toContain(path.join(project.dir, 'specship.config.json'));
  expect((err as Error).message).not.toContain(TOKEN);
  fs.rmSync(path.join(project.dir, 'specship.config.json'));

  // Token never shows in status, preview, flush output or the audit log —
  // on success and on failure.
  const s = await stub(acceptingHandler());
  saveTelemetryConfig({ endpoint: s.url, token: TOKEN, developer: 'sso|a' });
  emitN(2);
  const config = resolveTelemetryConfig(project.dir);
  const outputs: string[] = [];
  outputs.push(JSON.stringify(telemetryStatus(project.conn.getDb(), project.dir, config)));
  outputs.push((await previewLines(project.conn.getDb(), config)).lines.join('\n'));
  outputs.push(JSON.stringify(await flush()));
  outputs.push(fs.readFileSync(auditLogPath(project.dir), 'utf-8'));
  const deny = await stub((_req, res) => json(res, 401, { error: 'bad token', echo: TOKEN }));
  saveTelemetryConfig({ endpoint: deny.url, token: TOKEN });
  emitN(1);
  outputs.push(JSON.stringify(await flush()));
  outputs.push(JSON.stringify(telemetryStatus(project.conn.getDb(), project.dir, resolveTelemetryConfig(project.dir))));
  const cli = await runCli(['telemetry', 'flush', '-p', project.dir], cliEnv({ SPECSHIP_TELEMETRY_CONFIG: env.configPath }));
  expect(cli.status).toBe(1);
  outputs.push(cli.stdout + cli.stderr);
  // The stub saw the token on the wire — that's the only place it may go.
  expect(deny.requests[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
  for (const o of outputs) expect(o).not.toContain(TOKEN);
}

function reqTelem003A3(): void {
  expect(validateEndpoint('https://metrics.corp.example').host).toBe('metrics.corp.example');
  expect(validateEndpoint('http://localhost:8787').port).toBe('8787');
  expect(validateEndpoint('http://127.0.0.1:9').hostname).toBe('127.0.0.1');
  expect(validateEndpoint('http://[::1]:9').hostname).toBe('[::1]');
  expect(() => validateEndpoint('http://metrics.corp.example')).toThrow(/https/);
  expect(() => validateEndpoint('ftp://localhost')).toThrow(/https/);
  expect(() => validateEndpoint('not a url')).toThrow(/not a URL/);
  process.env.SPECSHIP_TELEMETRY_ENDPOINT = 'http://metrics.corp.example';
  process.env.SPECSHIP_TELEMETRY_TOKEN = 't';
  expect(() => resolveTelemetryConfig(project.dir)).toThrow(TelemetryConfigError);
}

// --- REQ-TELEM-004 ----------------------------------------------------------

async function reqTelem004A1(): Promise<void> {
  const send = async (policy: Record<string, unknown>): Promise<Array<Record<string, unknown>>> => {
    const s = await stub(acceptingHandler(policy));
    saveTelemetryConfig({ endpoint: s.url, token: 't', team: 'payments', developer: 'sso|alice' });
    emitN(1);
    const r = await flush();
    expect(r.ok).toBe(true);
    return postedLines(s);
  };
  expect((await send({ level: 'individual' }))[0]).toMatchObject({ developer: 'sso|alice', team: 'payments' });
  const hashed = (await send({ level: 'individual', developer_id: 'pseudonymised', salt: 'pepper' }))[0]!;
  expect(hashed.developer).toBe(createHash('sha256').update('pepper:sso|alice').digest('hex'));
  const team = (await send({ level: 'team' }))[0]!;
  expect(team.developer).toBeNull();
  expect(team.team).toBe('payments');

  // off: nothing goes, and the queued events are withheld for good.
  const off = await stub(acceptingHandler({ level: 'off' }));
  saveTelemetryConfig({ endpoint: off.url, token: 't', developer: 'sso|alice' });
  const ids = emitN(2);
  const r = await flush();
  expect(r).toMatchObject({ ok: true, withheld: 2, sent: 0 });
  expect(posted(off)).toHaveLength(0);
  for (const id of ids) expect(getEvent(project.conn.getDb(), id)!.status).toBe('withheld');
  const later = await stub(acceptingHandler({ level: 'individual' }));
  saveTelemetryConfig({ endpoint: later.url, token: 't' });
  await flush();
  expect(postedLines(later).map((l) => l.event_id)).not.toContain(ids[0]);
}

async function reqTelem004A2(): Promise<void> {
  expect(effectivePolicy(parsePolicy({ level: 'individual' }), 'off').level).toBe('off');
  expect(effectivePolicy(parsePolicy({ level: 'team' }), 'individual').level).toBe('team');
  expect(effectivePolicy(parsePolicy({ level: 'off' }), 'individual').level).toBe('off');

  const s = await stub(acceptingHandler({ level: 'team' }));
  saveTelemetryConfig({ endpoint: s.url, token: 't', developer: 'sso|alice', level: 'individual' });
  emitN(1);
  await flush();
  expect(postedLines(s)[0]!.developer).toBeNull();

  const s2 = await stub(acceptingHandler({ level: 'individual' }));
  saveTelemetryConfig({ endpoint: s2.url, token: 't', developer: 'sso|alice', level: 'off' });
  emitN(1);
  // A local `off` withholds the event as it is captured (REQ-DEVPORTAL-002.A3), so the flush sends nothing.
  await flush();
  expect(outboxCounts(project.conn.getDb()).withheld).toBe(1);
  expect(posted(s2)).toHaveLength(0);
}

async function reqTelem004A3(): Promise<void> {
  const items = (n: number, size = 10) => Array.from({ length: n }, (_, i) => ({ eventId: `e${i}`, line: 'x'.repeat(size) }));
  expect(buildBatches(items(5), { max_batch_events: 2, max_batch_bytes: 1e9 }).batches.map((b) => b.length)).toEqual([2, 2, 1]);
  // A policy can't raise the 500-event cap…
  expect(buildBatches(items(1200), { max_batch_events: 10_000, max_batch_bytes: 1e12 }).batches.map((b) => b.length)).toEqual([500, 500, 200]);
  // …or the 1 MB cap; an event over 1 MB on its own can never go.
  const big = buildBatches(items(4, 400_000), { max_batch_events: 500, max_batch_bytes: 1e12 });
  expect(big.batches.map((b) => b.length)).toEqual([2, 2]);
  for (const b of big.batches) expect(b.reduce((n, i) => n + i.line.length + 1, 0)).toBeLessThanOrEqual(1_048_576);
  expect(buildBatches([{ eventId: 'huge', line: 'x'.repeat(1_048_576) }], { max_batch_events: 500, max_batch_bytes: 1e12 }).oversize).toHaveLength(1);

  // End to end: the policy's limit shapes the POSTs.
  const s = await stub(acceptingHandler({ level: 'individual', max_batch_events: 2 }));
  saveTelemetryConfig({ endpoint: s.url, token: 't' });
  emitN(5);
  const r = await flush();
  expect(r).toMatchObject({ ok: true, sent: 5, batches: 3 });
  expect(posted(s).map((p) => p.body.split('\n').filter(Boolean).length)).toEqual([2, 2, 1]);
}

// --- REQ-TELEM-005 ----------------------------------------------------------

async function reqTelem005A1(): Promise<void> {
  const ids = emitN(3);
  const s = await stub((req, res) => {
    if (req.url === '/v1/policy') return json(res, 200, { level: 'individual' });
    return json(res, 200, {
      results: [
        { event_id: ids[0], status: 'accepted' },
        { event_id: ids[1], status: 'duplicate' },
        { event_id: ids[2], status: 'rejected', reason: 'unsupported-schema' },
      ],
    });
  });
  saveTelemetryConfig({ endpoint: s.url, token: TOKEN });
  const r = await flush();
  expect(r).toMatchObject({ ok: true, sent: 1, duplicates: 1, rejected: 1, pending: 0 });
  const post = posted(s)[0]!;
  expect(post.url).toBe('/v1/events');
  expect(post.headers['content-encoding']).toBe('gzip');
  expect(post.headers['content-type']).toBe('application/x-ndjson');
  expect(post.headers.authorization).toBe(`Bearer ${TOKEN}`);
  expect(post.body.split('\n').filter(Boolean)).toHaveLength(3);
  const db = project.conn.getDb();
  expect(getEvent(db, ids[0]!)!.status).toBe('sent');
  expect(getEvent(db, ids[1]!)!.status).toBe('sent');
  expect(getEvent(db, ids[2]!)).toMatchObject({ status: 'rejected', lastError: 'unsupported-schema' });
  const audit = fs.readFileSync(auditLogPath(project.dir), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
  expect(audit.map((a) => [a.event_id, a.outcome])).toEqual([
    [ids[0], 'accepted'],
    [ids[1], 'duplicate'],
  ]);
  // The rejected event never rides in a later batch.
  const more = emitN(1);
  await flush();
  const second = posted(s)[1]!.body;
  expect(second).toContain(more[0]);
  expect(second).not.toContain(ids[2]);
}

async function reqTelem005A2(): Promise<void> {
  // Unreachable.
  saveTelemetryConfig({ endpoint: await deadEndpoint(), token: 't' });
  emitN(2);
  let r = await flush();
  expect(r).toMatchObject({ ok: false, failure: 'network', pending: 2 });
  expect(outboxCounts(project.conn.getDb()).sent).toBe(0);

  // 503 with Retry-After: the automatic flush waits it out, an explicit one doesn't.
  let mode: 503 | 429 | 200 = 503;
  const s = await stub((req, res) => {
    if (req.url === '/v1/policy') return json(res, 200, { level: 'individual' });
    if (mode !== 200) return json(res, mode, { error: 'busy' }, { 'Retry-After': '120' });
    return acceptingHandler()(req, res);
  });
  saveTelemetryConfig({ endpoint: s.url, token: 't' });
  let clock = 1_800_000_000_000;
  const now = () => clock;
  r = await flush(true, now);
  expect(r).toMatchObject({ ok: false, failure: 'server', pending: 2 });
  expect(r.retryAt).toBe(new Date(clock + 120_000).toISOString());
  const before = s.requests.length;
  r = await flush(false, now);
  expect(r).toMatchObject({ ok: false, failure: 'backoff' });
  expect(s.requests.length).toBe(before);
  mode = 429;
  r = await flush(true, now); // explicit: tries at once
  expect(s.requests.length).toBeGreaterThan(before);
  expect(r).toMatchObject({ ok: false, failure: 'server', pending: 2 });
  expect(outboxCounts(project.conn.getDb()).sent).toBe(0);
  // After the window an automatic flush tries again and delivers.
  mode = 200;
  clock += 121_000;
  r = await flush(false, now);
  expect(r).toMatchObject({ ok: true, sent: 2, pending: 0 });
}

async function reqTelem005A3(): Promise<void> {
  const elsewhere = await stub(acceptingHandler());
  const s = await stub((_req, res) => {
    res.writeHead(307, { Location: `${elsewhere.url}/v1/policy` });
    res.end();
  });
  saveTelemetryConfig({ endpoint: s.url, token: TOKEN });
  emitN(1);
  let r = await flush();
  expect(r).toMatchObject({ ok: false, failure: 'redirect', pending: 1 });
  expect(elsewhere.requests).toHaveLength(0);

  for (const status of [401, 403]) {
    const deny = await stub((_req, res) => json(res, status, { error: 'nope' }));
    saveTelemetryConfig({ endpoint: deny.url, token: TOKEN });
    r = await flush();
    expect(r).toMatchObject({ ok: false, failure: 'auth', pending: 1 });
    expect(r.error).toMatch(/refused the telemetry token/);
  }
  expect(allEvents(project.conn.getDb()).every((e) => e.status === 'pending')).toBe(true);
}

describe('telemetry config and credentials (REQ-TELEM-003)', () => {
  it('REQ-TELEM-003.A1: config lives in an owner-only user file with per-field env overrides', reqTelem003A1);
  it('REQ-TELEM-003.A2: a repo credential is refused and the token never appears in output', reqTelem003A2);
  it('REQ-TELEM-003.A3: the endpoint must be https, or http on loopback only', reqTelem003A3);
});

describe('central policy (REQ-TELEM-004)', () => {
  it('REQ-TELEM-004.A1: the level decides whether and how the developer id is sent', reqTelem004A1);
  it('REQ-TELEM-004.A2: a local level lowers the central level and never raises it', reqTelem004A2);
  it('REQ-TELEM-004.A3: batches respect the policy limit and the 500-event / 1 MB caps', reqTelem004A3);
});

describe('delivery (REQ-TELEM-005)', () => {
  it('REQ-TELEM-005.A1: gzip NDJSON with a bearer token; per-event results drive state and the audit log', reqTelem005A1);
  it('REQ-TELEM-005.A2: offline, 429 and 5xx keep events queued with backoff', reqTelem005A2);
  it('REQ-TELEM-005.A3: redirects are refused and auth errors keep events', reqTelem005A3);
});
