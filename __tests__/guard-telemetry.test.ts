/**
 * GUARD-DOC REQ-GUARD-016 — guard denials, bypasses and guard errors are
 * queued in the telemetry outbox as `specship.guard/1`, fail open, and carry
 * no path, prompt or command.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { gzipSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runGuardHook } from '../src/guard/hook';
import { readGuardEvents } from '../src/guard/events';
import { emptyWorkState, writeWorkState } from '../src/guard/work-state';
import { recordBypass } from '../src/lifecycle/approve';
import { allEvents } from '../src/telemetry/outbox';
import { schemaFields, type TelemetryEnvelope } from '../src/telemetry/schemas';
import { startTelemetryBackend, type TelemetryBackend } from '../src/telemetry/backend';
import { getDatabasePath } from '../src/db';
import { isolateTelemetryEnv, makeProject } from './helpers/telemetry-fixtures';

let project: ReturnType<typeof makeProject>;
let telem: ReturnType<typeof isolateTelemetryEnv>;
let backend: TelemetryBackend | null = null;

beforeEach(() => {
  telem = isolateTelemetryEnv();
  project = makeProject('guard-telem-');
  writeWorkState(project.dir, emptyWorkState());
});
afterEach(async () => {
  await backend?.close();
  backend = null;
  project.cleanup();
  telem.restore();
});

const payload = (tool: string, input: Record<string, unknown>): string =>
  JSON.stringify({ hook_event_name: 'BeforeTool', tool_name: tool, tool_input: input, cwd: project.dir, session_id: 's' });

function guardEvents(): TelemetryEnvelope[] {
  return allEvents(project.conn.getDb())
    .filter((r) => r.schema === 'specship.guard/1')
    .map((r) => r.envelope);
}

function reqGuard016A1(): void {
  const deny = runGuardHook('tool', payload('write_file', { file_path: 'src/secret-path.ts', content: 'x' }));
  expect(JSON.parse(deny).decision).toBe('deny');
  expect(recordBypass({ projectRoot: project.dir, reason: 'hotfix INC-42', env: {} }).ok).toBe(true);
  let t = 0;
  runGuardHook('tool', payload('write_file', { file_path: 'specs/a.md' }), { now: () => (t += 500) });
  const events = guardEvents();
  expect(events.map((e) => e.payload.event)).toEqual(['deny', 'bypass', 'guard_error']);
  expect(events[0]!.payload).toMatchObject({ event: 'deny', rule: 'G2', tool: 'write_file', state: 'idle' });
  expect(events[2]!.payload).toMatchObject({ event: 'guard_error', error_class: 'over-budget' });
  const rows = allEvents(project.conn.getDb());
  expect(rows.filter((r) => r.schema === 'specship.guard/1').every((r) => r.status === 'pending')).toBe(true);
}

async function reqGuard016A2(): Promise<void> {
  runGuardHook('tool', payload('write_file', { file_path: 'src/secret-path.ts', content: 'TOP-SECRET-BODY' }));
  runGuardHook('tool', payload('run_shell_command', { command: 'git push --force origin SECRET-BRANCH' }));
  const fields = Object.keys(schemaFields('specship.guard/1')!);
  const events = guardEvents();
  expect(events.length).toBe(2);
  for (const e of events) {
    for (const k of Object.keys(e.payload)) expect(fields, k).toContain(k);
    const text = JSON.stringify(e);
    expect(text).not.toContain('secret-path');
    expect(text).not.toContain('TOP-SECRET-BODY');
    expect(text).not.toContain('SECRET-BRANCH');
  }
  backend = await startTelemetryBackend({ dbPath: ':memory:', tokens: { t: { kind: 'developer', subject: 'sso|dev' } } });
  const body = gzipSync(events.map((e) => JSON.stringify(e)).join('\n'));
  const res = await fetch(`${backend.url}/v1/events`, { method: 'POST', headers: { Authorization: 'Bearer t', 'Content-Encoding': 'gzip' }, body });
  const json = (await res.json()) as { accepted: number; rejected: number };
  expect(json).toMatchObject({ accepted: 2, rejected: 0 });
}

function reqGuard016A3(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-nostore-'));
  try {
    fs.mkdirSync(path.join(dir, '.specship'));
    const out = runGuardHook('tool', JSON.stringify({ hook_event_name: 'BeforeTool', tool_name: 'write_file', tool_input: { file_path: 'src/a.ts' }, cwd: dir }));
    expect(JSON.parse(out).decision).toBe('deny');
    expect(readGuardEvents(dir).map((e) => e.type)).toEqual(['deny']);
    expect(fs.existsSync(getDatabasePath(dir))).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('GUARD-DOC — guard telemetry', () => {
  it('REQ-GUARD-016.A1: a denial, a bypass and an over-budget hook each queue one specship.guard/1 event', reqGuard016A1);
  it('REQ-GUARD-016.A2: the payload holds only schema fields, no path, prompt or command, and the backend accepts it', reqGuard016A2);
  it('REQ-GUARD-016.A3: with no store the denial still stands and is logged, and no store is created', reqGuard016A3);
});
