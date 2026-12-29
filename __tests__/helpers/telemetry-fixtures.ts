/**
 * Shared fixtures for the TELEM-DOC suites: an initialised project store, an
 * isolated telemetry config (never the real ~/.specship), a capturing HTTP stub
 * and a seeded workflow run.
 */
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { gunzipSync } from 'zlib';
import type { AddressInfo } from 'net';
import { DatabaseConnection, getDatabasePath } from '../../src/db';
import { SpecQueries } from '../../src/db/spec-queries';

export const BIN = path.resolve(__dirname, '../../dist/bin/specship.js');

/** A temp project with an initialised `.specship/specship.db`. */
export function makeProject(prefix = 'telem-'): { dir: string; conn: DatabaseConnection; cleanup: () => void } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const conn = DatabaseConnection.initialize(getDatabasePath(dir));
  return {
    dir,
    conn,
    cleanup: () => {
      try {
        conn.close();
      } catch {
        /* closed */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const TELEMETRY_ENV = [
  'SPECSHIP_PORTAL_URL',
  'SPECSHIP_PORTAL_TOKEN',
  'SPECSHIP_PORTAL_FILE',
  'SPECSHIP_TELEMETRY_CONFIG',
  'SPECSHIP_TELEMETRY_ENDPOINT',
  'SPECSHIP_TELEMETRY_TOKEN',
  'SPECSHIP_TELEMETRY_TEAM',
  'SPECSHIP_TELEMETRY_DEVELOPER',
  'SPECSHIP_TELEMETRY_LEVEL',
  'SPECSHIP_TELEMETRY_COLLECT',
  'SPECSHIP_TELEMETRY_CA_CERT',
  'SPECSHIP_TELEMETRY_INSECURE_TLS',
  'SPECSHIP_TELEMETRY_DRAIN_MS',
];

/** Point the config at a temp file and clear every telemetry env var. */
export function isolateTelemetryEnv(): { configPath: string; restore: () => void } {
  const saved = new Map(TELEMETRY_ENV.map((k) => [k, process.env[k]]));
  for (const k of TELEMETRY_ENV) delete process.env[k];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'telem-home-'));
  const configPath = path.join(home, '.specship', 'telemetry.json');
  process.env.SPECSHIP_TELEMETRY_CONFIG = configPath;
  // never read the endpoint packaged from a developer's .env into a test
  process.env.SPECSHIP_PORTAL_FILE = '';
  return {
    configPath,
    restore: () => {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

/** A clean env for a spawned CLI: no inherited telemetry vars. */
export function cliEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of TELEMETRY_ENV) delete env[k];
  for (const k of ['CI', 'JENKINS_URL', 'BUILD_ID', 'TF_BUILD']) delete env[k];
  // never read the machine's own git identity into a test event
  return { ...env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', SPECSHIP_PORTAL_FILE: '', ...extra };
}

export interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  /** Body, gunzipped when gzip-encoded. */
  body: string;
}

export interface Stub {
  url: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

/** A capturing HTTP stub; the handler answers each request. */
export function startStub(
  handler: (req: CapturedRequest, res: http.ServerResponse) => void,
): Promise<Stub> {
  const requests: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const body = /gzip/.test(String(req.headers['content-encoding'] ?? '')) ? gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
      const captured = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body };
      requests.push(captured);
      handler(captured, res);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

export function json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

/** A stub backend: policy as given, every event accepted. */
export function acceptingHandler(policy: Record<string, unknown> = { level: 'individual' }) {
  return (req: CapturedRequest, res: http.ServerResponse): void => {
    if (req.url === '/v1/policy') return json(res, 200, policy);
    const results = req.body
      .split('\n')
      .filter(Boolean)
      .map((l) => ({ event_id: (JSON.parse(l) as { event_id: string }).event_id, status: 'accepted' }));
    return json(res, 200, { results });
  };
}

/** A port with nothing listening on it. */
export async function deadEndpoint(): Promise<string> {
  const s = await startStub(() => undefined);
  await s.close();
  return s.url;
}

/** A vitest JSON report with the given statuses, written into the project. */
export function writeVitestReport(dir: string, statuses: Array<'passed' | 'failed' | 'skipped'>): string {
  const file = path.join(dir, 'reports', 'vitest.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      testResults: [
        {
          name: path.join(dir, '__tests__', 'billing.test.ts'),
          assertionResults: statuses.map((status, i) => ({ title: `case ${i}`, fullName: `billing case ${i}`, ancestorTitles: ['billing'], status })),
        },
      ],
    }),
  );
  return file;
}

/** Seed a settled run directly in the store (no executor). */
export function seedRun(
  conn: DatabaseConnection,
  dir: string,
  opts: { runId: string; specId?: string; reportPath?: string; secret?: string },
): void {
  const sq = new SpecQueries(conn.getDb());
  const t0 = 1_766_000_000_000;
  sq.insertWorkflowRun({
    id: opts.runId,
    workflowName: 'spec-implement',
    status: 'completed',
    inputs: { SPEC_ID: opts.specId ?? 'REQ-PAY-014', JIRA_KEY: 'PAY-1423', NOTE: opts.secret ?? 'free text' },
    startedAt: t0,
    completedAt: t0 + 60_000,
    lastActivityAt: t0 + 60_000,
    createdAt: t0,
    errorMessage: opts.secret,
    metadata: { agent: 'gemini', outputs: { implement: { text: opts.secret ?? 'output' } } },
  });
  const ev = (eventType: string, data: Record<string, unknown>, at: number): void =>
    sq.insertWorkflowEvent({ workflowRunId: opts.runId, eventType: eventType as never, data, createdAt: t0 + at });
  ev('run_started', { workflowName: 'spec-implement', inputs: { NOTE: opts.secret } }, 0);
  ev('step_started', { stepId: 'implement', kind: 'prompt' }, 1_000);
  ev('step_failed', { stepId: 'implement', error: opts.secret ?? 'boom' }, 5_000);
  ev('step_started', { stepId: 'implement', kind: 'prompt' }, 6_000);
  ev('step_completed', { stepId: 'implement', stats: { model: 'gemini-3.8-flash', durationMs: 20_000 } }, 26_000);
  ev('step_started', { stepId: 'verify', kind: 'bash' }, 27_000);
  ev('step_completed', { stepId: 'verify' }, 37_000);
  ev('approval_requested', { nodeId: 'final', message: opts.secret }, 38_000);
  ev('approval_rejected', { nodeId: 'final', comment: opts.secret }, 39_000);
  ev('approval_granted', { nodeId: 'final', comment: opts.secret }, 40_000);
  ev('step_started', { stepId: 'final', kind: 'approval' }, 40_500);
  ev('step_completed', { stepId: 'final' }, 41_000);
  ev('step_started', { stepId: 'spec_gate', kind: 'approval' }, 41_500);
  ev('step_completed', { stepId: 'spec_gate' }, 42_000);
  if (opts.reportPath) {
    const nodes = path.join(dir, '.specship', 'artifacts', 'runs', opts.runId, 'nodes');
    fs.mkdirSync(nodes, { recursive: true });
    fs.writeFileSync(path.join(nodes, 'verify.md'), `${opts.secret ?? ''}\nVERIFY_RESULT=ran-and-passed\nVERIFY_REPORT=${opts.reportPath} (ingest after merge: x)\n`);
  }
}

/**
 * Run the built CLI without blocking the event loop, so in-process stub
 * servers keep answering while it runs.
 */
export function runCli(
  args: string[],
  env: NodeJS.ProcessEnv,
  input?: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { spawn } = require('child_process') as typeof import('child_process');
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}
