/**
 * TELEM-DOC phase exit (REQ-TELEM-009): the reference backend runs as a real
 * local server (`specship telemetry backend`), and the built CLI queues and
 * flushes against it — once as a developer laptop (config file, developer
 * token) and once as Jenkins (environment only, service token).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import { gzipSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase } from '../src/db/sqlite-adapter';
import { reportEventId } from '../src/telemetry/report';
import {
  BIN,
  cliEnv,
  deadEndpoint,
  makeProject,
  runCli,
  seedRun,
  writeVitestReport,
} from './helpers/telemetry-fixtures';

interface Backend {
  url: string;
  dbFile: string;
  child: ChildProcess;
  stop: () => Promise<void>;
}

let work: string;
const backends: Backend[] = [];
const projects: Array<ReturnType<typeof makeProject>> = [];

beforeEach(() => {
  work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'telem-e2e-')));
  fs.writeFileSync(
    path.join(work, 'tokens.json'),
    JSON.stringify({
      'dev-alice-token': { kind: 'developer', subject: 'sso|alice' },
      'jenkins-token': { kind: 'service', subject: 'jenkins-payments' },
    }),
  );
});
afterEach(async () => {
  while (backends.length) await backends.pop()!.stop();
  while (projects.length) projects.pop()!.cleanup();
  fs.rmSync(work, { recursive: true, force: true });
});

function startBackend(port = 0): Promise<Backend> {
  const dbFile = path.join(work, 'backend.db');
  const child = spawn(process.execPath, [BIN, 'telemetry', 'backend', '--port', String(port), '--db', dbFile, '--tokens', path.join(work, 'tokens.json')], {
    env: cliEnv({}),
  });
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`backend did not start: ${out}`)), 15_000);
    child.stderr!.on('data', (d: Buffer) => (out += d.toString()));
    child.stdout!.on('data', (d: Buffer) => {
      out += d.toString();
      const m = /listening on (http:\/\/\S+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        const b: Backend = {
          url: m[1]!,
          dbFile,
          child,
          stop: () =>
            new Promise((done) => {
              if (child.exitCode !== null) return done();
              child.once('exit', () => done());
              child.kill('SIGTERM');
            }),
        };
        backends.push(b);
        resolve(b);
      }
    });
  });
}

function stored(b: Backend): Array<Record<string, any>> {
  const { db } = createDatabase(b.dbFile);
  try {
    return (db.prepare('SELECT * FROM events ORDER BY received_at').all() as Array<Record<string, any>>).map((r) => ({
      ...r,
      payload: JSON.parse(r.payload),
    }));
  } finally {
    db.close();
  }
}

/** A workspace with a settled run that left a test report. */
function workspace(runId: string): ReturnType<typeof makeProject> {
  const p = makeProject('telem-ws-');
  projects.push(p);
  seedRun(p.conn, p.dir, { runId, reportPath: writeVitestReport(p.dir, ['passed', 'passed', 'passed']) });
  return p;
}

function laptopEnv(endpoint: string): NodeJS.ProcessEnv {
  const cfg = path.join(work, 'home', '.specship', 'telemetry.json');
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  fs.writeFileSync(cfg, JSON.stringify({ endpoint, token: 'dev-alice-token', team: 'payments', developer: 'sso|alice' }), { mode: 0o600 });
  return cliEnv({ SPECSHIP_TELEMETRY_CONFIG: cfg });
}

function jenkinsEnv(endpoint: string): NodeJS.ProcessEnv {
  return cliEnv({
    SPECSHIP_TELEMETRY_CONFIG: path.join(work, 'no-such-home', 'telemetry.json'),
    SPECSHIP_TELEMETRY_ENDPOINT: endpoint,
    SPECSHIP_TELEMETRY_TOKEN: 'jenkins-token',
    SPECSHIP_TELEMETRY_TEAM: 'payments',
    // what a Jenkins agent sets; the run is CI work, not a developer's
    JENKINS_URL: 'https://jenkins.corp.example/',
    BUILD_ID: '1042',
  });
}

async function ok(args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  const r = await runCli(args, env);
  expect(r.status, `${args.join(' ')}\n${r.stdout}\n${r.stderr}`).toBe(0);
  return r.stdout + r.stderr;
}

async function reqTelem009A1(): Promise<void> {
  const b = await startBackend();
  const laptop = workspace('run-laptop-0001');
  const jenkins = workspace('run-jenkins-0001');

  await ok(['telemetry', 'report', 'run-laptop-0001', '-p', laptop.dir], laptopEnv(b.url));
  await ok(['telemetry', 'flush', '-p', laptop.dir], laptopEnv(b.url));

  expect(fs.existsSync(path.join(work, 'no-such-home'))).toBe(false);
  await ok(['telemetry', 'report', 'run-jenkins-0001', '-p', jenkins.dir], jenkinsEnv(b.url));
  await ok(['telemetry', 'flush', '-p', jenkins.dir], jenkinsEnv(b.url));

  const rows = stored(b).filter((r) => r.schema === 'specship.quality/1');
  expect(rows).toHaveLength(2);
  const l = rows.find((r) => r.run_id === 'run-laptop-0001')!;
  const j = rows.find((r) => r.run_id === 'run-jenkins-0001')!;
  expect(l).toMatchObject({ event_id: reportEventId('run-laptop-0001'), schema: 'specship.quality/1', submitter_kind: 'developer', submitter: 'sso|alice', developer: 'sso|alice', team: 'payments' });
  expect(j).toMatchObject({ event_id: reportEventId('run-jenkins-0001'), schema: 'specship.quality/1', submitter_kind: 'service', submitter: 'jenkins-payments', developer: null, team: 'payments' });
  for (const r of [l, j]) {
    expect(r.payload).toMatchObject({ requirement: 'REQ-PAY-014', run_status: 'completed', tests: { example: { total: 3, passed: 3 } } });
  }
}

async function reqTelem009A2(): Promise<void> {
  const endpoint = await deadEndpoint();
  const port = Number(new URL(endpoint).port);
  const p = workspace('run-offline-0001');
  await ok(['telemetry', 'report', 'run-offline-0001', '-p', p.dir], laptopEnv(endpoint));
  const down = await runCli(['telemetry', 'flush', '-p', p.dir], laptopEnv(endpoint));
  expect(down.status).toBe(1);
  expect(down.stderr).toMatch(/could not reach/);
  const status = JSON.parse(await ok(['telemetry', 'status', '-p', p.dir, '--json'], laptopEnv(endpoint)));
  const queued = status.queue.pending as number;
  expect(queued).toBeGreaterThanOrEqual(1); // the quality report and its stage events

  const b = await startBackend(port); // the backend comes back on the same address
  expect(b.url).toBe(endpoint);
  await ok(['telemetry', 'flush', '-p', p.dir], laptopEnv(endpoint));
  expect(stored(b).filter((r) => r.schema === 'specship.quality/1').map((r) => r.run_id)).toEqual(['run-offline-0001']);
  expect(stored(b)).toHaveLength(queued);
  const after = JSON.parse(await ok(['telemetry', 'status', '-p', p.dir, '--json'], laptopEnv(endpoint)));
  expect(after.queue).toMatchObject({ pending: 0, sent: queued });
}

async function reqTelem009A3(): Promise<void> {
  const b = await startBackend();
  const p = workspace('run-fields-0001');
  const out = await ok(
    ['telemetry', 'emit', 'specship.stage/1', '-p', p.dir, '--run', 'run-fields-0001', '--data', JSON.stringify({ stage: 'verify', status: 'completed', stdout: 'secret build log' })],
    laptopEnv(b.url),
  );
  expect(out).toMatch(/dropped fields not in specship\.stage\/1: stdout/);
  expect(out).not.toContain('secret build log');
  await ok(['telemetry', 'flush', '-p', p.dir], laptopEnv(b.url));
  const rows = stored(b);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.payload).toEqual({ stage: 'verify', status: 'completed' });
  expect(JSON.stringify(rows)).not.toContain('secret build log');
}

async function reqTelem009A4(): Promise<void> {
  const b = await startBackend();
  const p = workspace('run-replay-0001');
  const env = laptopEnv(b.url);
  await ok(['telemetry', 'report', 'run-replay-0001', '-p', p.dir], env);
  await ok(['telemetry', 'emit', 'specship.commit/1', '-p', p.dir, '--data', '{"files_changed":3}'], env);
  const preview = (await runCli(['telemetry', 'preview', '-p', p.dir], env)).stdout.trim().split('\n');
  // the quality report, its stage events and the commit event
  expect(preview.length).toBeGreaterThanOrEqual(2);
  await ok(['telemetry', 'flush', '-p', p.dir], env);
  expect(stored(b)).toHaveLength(preview.length);

  // Replay the identical batch on the wire.
  const res = await fetch(`${b.url}/v1/events`, {
    method: 'POST',
    headers: { Authorization: 'Bearer dev-alice-token', 'Content-Type': 'application/x-ndjson', 'Content-Encoding': 'gzip' },
    body: gzipSync(Buffer.from(preview.join('\n') + '\n')),
  });
  const body = (await res.json()) as { results: Array<{ status: string }> };
  expect(body.results.map((r) => r.status)).toEqual(preview.map(() => 'duplicate'));

  // A client that lost its "sent" marks re-sends everything: still no new rows.
  p.conn.getDb().exec("UPDATE telemetry_outbox SET status = 'pending', sent_at = NULL");
  const again = JSON.parse(await ok(['telemetry', 'flush', '-p', p.dir, '--json'], env));
  expect(again).toMatchObject({ ok: true, sent: 0, duplicates: preview.length, pending: 0 });
  expect(stored(b)).toHaveLength(preview.length);
}

describe('phase exit (REQ-TELEM-009)', () => {
  it('REQ-TELEM-009.A1: a run report arrives from a laptop and from Jenkins, each attributed', reqTelem009A1, 60_000);
  it('REQ-TELEM-009.A2: an offline run arrives on reconnect', reqTelem009A2, 60_000);
  it('REQ-TELEM-009.A3: an unknown field is dropped end to end', reqTelem009A3, 60_000);
  it('REQ-TELEM-009.A4: a replayed batch creates no duplicates', reqTelem009A4, 60_000);
});
