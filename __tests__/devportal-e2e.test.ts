/**
 * DEVPORTAL-DOC end to end: SpecShip-lite's own capture and outbox deliver to a
 * running SpecShip developer portal, which stores the events once and shows the
 * session. Opt-in: set PORTAL_E2E_URL (e.g. http://127.0.0.1:8480) and
 * PORTAL_E2E_TOKEN; PORTAL_E2E_ADMIN / PORTAL_E2E_PASSWORD sign in to read back.
 */
import * as path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveTelemetryConfig, resolveTelemetryConfig } from '../src/telemetry/config';
import { flushOutbox } from '../src/telemetry/client';
import { emitEvent } from '../src/telemetry/emit';
import { allEvents, outboxCounts } from '../src/telemetry/outbox';
import { clearIdentityCache } from '../src/telemetry/identity';
import { captureSessionEnd, captureSessionStart, captureTurns } from '../src/telemetry/session-capture';
import { isolateTelemetryEnv, makeProject } from './helpers/telemetry-fixtures';

const URL_ = process.env.PORTAL_E2E_URL;
const TOKEN = process.env.PORTAL_E2E_TOKEN;
const FIXTURE = path.join(__dirname, 'fixtures', 'devportal', 'gemini-0.74.1-session.jsonl');
const SESSION = '7c1e2f40-9b3d-4e61-a0f2-58d4c1b7e903';

let project: ReturnType<typeof makeProject>;
let env: ReturnType<typeof isolateTelemetryEnv>;
beforeEach(() => {
  env = isolateTelemetryEnv();
  project = makeProject('devportal-e2e-');
  clearIdentityCache();
});
afterEach(() => {
  project.cleanup();
  env.restore();
  clearIdentityCache();
});

function git(dir: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
}

async function adminSession(): Promise<string> {
  const res = await fetch(`${URL_}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ adminId: process.env.PORTAL_E2E_ADMIN ?? 'selvakumaresra', password: process.env.PORTAL_E2E_PASSWORD ?? 'portal-dev-admin' }),
  });
  expect(res.status).toBe(200);
  return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
}

async function deliversACapturedSessionToThePortal(): Promise<void> {
  git(project.dir, 'init', '-q', '-b', 'feat/refunds');
  git(project.dir, 'config', 'user.email', 'priya.raman@corp.example');
  git(project.dir, 'remote', 'add', 'origin', 'git@git.corp.example:pay/app.git');
  saveTelemetryConfig({ endpoint: URL_!, token: TOKEN!, level: 'individual', team: 'Payments' } as Parameters<typeof saveTelemetryConfig>[0]);

  const db = project.conn.getDb();
  const capture = (session: string) => {
    const hook = (event: string, extra: Record<string, unknown> = {}) =>
      ({ session_id: session, hook_event_name: event, transcript_path: FIXTURE, ...extra }) as Parameters<typeof captureTurns>[2];
    captureSessionStart(db, project.dir, hook('SessionStart', { timestamp: '2026-12-14T09:02:11.481Z' }));
    captureTurns(db, project.dir, hook('AfterAgent'));
    captureSessionEnd(db, project.dir, hook('SessionEnd', { timestamp: '2026-12-14T09:10:00.000Z', reason: 'exit' }));
  };
  const flush = async () => {
    const r = await flushOutbox({ db, projectRoot: project.dir, config: resolveTelemetryConfig(project.dir), force: true });
    expect(r.ok, r.error).toBe(true);
    expect(r.rejected).toBe(0);
    expect(outboxCounts(db).pending).toBe(0);
    return r;
  };
  const cookie = await adminSession();
  const view = (session: string) => fetch(`${URL_}/api/sessions/${session}`, { headers: { Cookie: cookie } });

  // 1. Under the test runner the client marks events source "test": stored, never shown or counted.
  capture(SESSION);
  const asTest = allEvents(db).length;
  const r1 = await flush();
  expect(r1.sent + r1.duplicates).toBe(asTest);
  expect(allEvents(db).every((e) => e.envelope.source === 'test')).toBe(true);
  expect((await view(SESSION)).status).toBe(404);

  // 2. A developer's session (no test or CI markers) is delivered once and shown with its turns.
  const session = `e2e-${Date.now().toString(36)}-${process.pid}`;
  const saved = process.env.VITEST;
  delete process.env.VITEST;
  try {
    capture(session);
    emitEvent(db, project.dir, { schema: 'specship.stage/1', sessionId: session, payload: { workflow: 'yolo-feature', stage: 'verify', kind: 'gate', status: 'completed', attempt: 1, gate_outcome: 'pass' } });
  } finally {
    process.env.VITEST = saved;
  }
  const mine = allEvents(db).filter((e) => e.envelope.session_id === session);
  expect(mine.length).toBeGreaterThan(10);
  expect(mine.every((e) => e.envelope.source === 'developer')).toBe(true);
  const r2 = await flush();
  expect(r2.sent).toBe(mine.length);
  expect(r2.duplicates).toBe(0);

  const res = await view(session);
  expect(res.status).toBe(200);
  const s = (await res.json()) as { developer: string; repo: string; textCollected: boolean; turns: Array<{ turn: number; prompt: string | null; toolCalls: unknown[] }> };
  expect(s.developer).toBe('priya.raman@corp.example');
  expect(s.repo).toBe('git.corp.example/pay/app');
  expect(s.turns.map((t) => t.turn)).toEqual([1, 2, 3]);
  expect(s.turns.reduce((n, t) => n + t.toolCalls.length, 0)).toBe(7);
  expect(s.textCollected).toBe(true);
  expect(s.turns[0]!.prompt).toBeTruthy();
  // session text is stored as received (owner decision, REQ-DEVPORTAL-006)
  expect(s.turns[0]!.prompt).toContain('password=hunter2');
}

describe.skipIf(!URL_ || !TOKEN)('DEVPORTAL end to end against a running portal', () => {
  it('captures a Gemini session and delivers it to the portal exactly once (REQ-DEVPORTAL-011, REQ-PORTAL-001.A1)', deliversACapturedSessionToThePortal, 60_000);
});
