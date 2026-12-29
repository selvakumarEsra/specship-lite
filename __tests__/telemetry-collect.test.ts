/**
 * COLLECT-DOC: one switch turns every telemetry capture and send on or off.
 *
 * Uses a temporary telemetry.json (SPECSHIP_TELEMETRY_CONFIG), a real project
 * outbox, the session-capture hook on the recorded Gemini fixture, a capturing
 * HTTP backend and the built CLI. Never touches ~/.specship.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpecShip } from '../src';
import { DatabaseConnection, getDatabasePath } from '../src/db';
import { SpecQueries } from '../src/db/spec-queries';
import { flushOutbox } from '../src/telemetry/client';
import { collectionEnabled, collectionState, resolveTelemetryConfig } from '../src/telemetry/config';
import { ensurePortalDefaults } from '../src/telemetry/defaults';
import { emitEvent } from '../src/telemetry/emit';
import { allEvents, outboxCounts } from '../src/telemetry/outbox';
import { queueRunReport } from '../src/telemetry/report';
import { captureTurns } from '../src/telemetry/session-capture';
import { recordToolCall } from '../src/telemetry/tool-capture';
import { recordCliCommand } from '../src/telemetry/cli-capture';
import { handleCliTool } from '../src/mcp/cli-tools';
import { acceptingHandler, BIN, cliEnv, isolateTelemetryEnv, makeProject, startStub, type Stub } from './helpers/telemetry-fixtures';

const FIXTURE = path.join(__dirname, 'fixtures', 'devportal', 'gemini-0.74.1-session.jsonl');
const SESSION = '7c1e2f40-9b3d-4e61-a0f2-58d4c1b7e903';
const BUILT = fs.existsSync(BIN);

let project: ReturnType<typeof makeProject>;
let env: ReturnType<typeof isolateTelemetryEnv>;
let stub: Stub | null = null;
beforeEach(() => {
  env = isolateTelemetryEnv();
  project = makeProject('collect-');
});
afterEach(async () => {
  await stub?.close();
  stub = null;
  project.cleanup();
  env.restore();
});

const db = () => project.conn.getDb();
const rows = () => allEvents(db()).length;
const writeConfig = (c: Record<string, unknown>) => {
  fs.mkdirSync(path.dirname(env.configPath), { recursive: true });
  fs.writeFileSync(env.configPath, JSON.stringify(c), { mode: 0o600 });
};
const readConfig = () => JSON.parse(fs.readFileSync(env.configPath, 'utf-8')) as Record<string, unknown>;
const hook = (transcript: string) => ({ session_id: SESSION, transcript_path: transcript, hook_event_name: 'AfterAgent' });
const emitOne = (n: number) => emitEvent(db(), project.dir, { schema: 'specship.tool/1', payload: { tool: `t${n}`, duration_ms: n, outcome: 'ok' } });

/** A one-turn Gemini transcript under a fresh session id. */
function freshTranscript(): { file: string; session: string } {
  const session = `s-${Math.random().toString(36).slice(2)}`;
  const at = '2026-12-14T09:00:00.000Z';
  const file = path.join(project.dir, `${session}.json`);
  fs.writeFileSync(file, JSON.stringify({
    sessionId: session, startTime: at,
    messages: [
      { id: 'u', type: 'user', content: [{ text: 'hi' }], timestamp: at },
      { id: 'g', type: 'gemini', model: 'gemini-3.8-flash', content: 'ok', timestamp: '2026-12-14T09:00:05.000Z', tokens: { input: 10, output: 2, cached: 0 } },
    ],
  }));
  return { file, session };
}

function seedRun(runId: string): void {
  const sq = new SpecQueries(db());
  const t0 = Date.parse('2026-12-14T10:00:00Z');
  sq.insertWorkflowRun({ id: runId, workflowName: 'spec-implement', status: 'completed', inputs: { SPEC_ID: 'REQ-PAY-031' }, startedAt: t0, completedAt: t0 + 1000, lastActivityAt: t0 + 1000, createdAt: t0, metadata: {} } as never);
  sq.insertWorkflowEvent({ workflowRunId: runId, eventType: 'step_started' as never, data: { stepId: 'plan', kind: 'prompt' }, createdAt: t0 + 10 } as never);
  sq.insertWorkflowEvent({ workflowRunId: runId, eventType: 'step_completed' as never, data: { stepId: 'plan', stats: { durationMs: 5, tokens: { input: 1, output: 1 } } }, createdAt: t0 + 20 } as never);
}

// ---------------------------------------------------------------- REQ-COLLECT-001

async function reqCollect001A1(): Promise<void> {
  writeConfig({ collect: false });
  // session capture
  captureTurns(db(), project.dir, hook(FIXTURE));
  // MCP tool call
  recordToolCall(db(), project.dir, { tool: 'specship_spec', durationMs: 3, isError: false, refused: false, responseBytes: 10 });
  // run and stage report
  seedRun('r-1');
  queueRunReport(db(), project.dir, 'r-1');
  // CLI command
  expect(recordCliCommand('sync', Date.now(), 0, { cwd: project.dir, env: {} })).toBe(false);
  // direct emit (specship telemetry emit) reports it was not collected
  expect(emitOne(1).outcome).toBe('not-collected');
  expect(rows()).toBe(0);
  // spec sync: lifecycle and inventory events
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'collect-repo-')));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    fs.mkdirSync(path.join(dir, 'specs'));
    fs.writeFileSync(path.join(dir, 'specs', 'a.md'), '<!-- id: A-DOC -->\n# A\n\n<!-- id: REQ-A-001 -->\n## A MUST work\n\n## Acceptance\n<!-- id: REQ-A-001.A1 -->\n- works\n');
    const cg = await SpecShip.init(dir, { index: true, silent: true } as never);
    await cg.sync();
    cg.close();
    const conn = DatabaseConnection.open(getDatabasePath(dir));
    try {
      expect(allEvents(conn.getDb())).toHaveLength(0);
    } finally {
      conn.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function reqCollect001A2(): Promise<void> {
  for (let i = 1; i <= 3; i++) emitOne(i); // collected while on (no file)
  expect(outboxCounts(db()).pending).toBe(3);
  stub = await startStub(acceptingHandler());
  writeConfig({ endpoint: stub.url, token: 'tok', collect: false });
  const r = await flushOutbox({ db: db(), projectRoot: project.dir, config: resolveTelemetryConfig(project.dir), force: true });
  expect(stub.requests).toHaveLength(0);
  expect(r).toMatchObject({ failure: 'collection-off', sent: 0, pending: 3 });
  expect(r.error).toMatch(/collection is off/);
  expect(outboxCounts(db()).pending).toBe(3);
}

async function reqCollect001A3(): Promise<void> {
  for (let i = 1; i <= 3; i++) emitOne(i);
  stub = await startStub(acceptingHandler());
  writeConfig({ endpoint: stub.url, token: 'tok', collect: false });
  await flushOutbox({ db: db(), projectRoot: project.dir, config: resolveTelemetryConfig(project.dir), force: true });
  writeConfig({ endpoint: stub.url, token: 'tok', collect: true });
  const t = freshTranscript();
  const r = captureTurns(db(), project.dir, { session_id: t.session, transcript_path: t.file, hook_event_name: 'AfterAgent' });
  expect(r.turns).toBe(1);
  const pending = outboxCounts(db()).pending;
  expect(pending).toBeGreaterThan(3); // the three that waited, and the hook's own
  const f = await flushOutbox({ db: db(), projectRoot: project.dir, config: resolveTelemetryConfig(project.dir), force: true });
  // Everything queued leaves the queue: sent, or withheld by the backend's policy.
  expect(f).toMatchObject({ ok: true, pending: 0 });
  expect(f.sent + f.withheld).toBe(pending);
  const sent = stub.requests.filter((q) => q.url !== '/v1/policy').flatMap((q) => q.body.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { schema: string; payload: { tool?: string; event?: string } }));
  expect(sent.filter((e) => e.schema === 'specship.tool/1').map((e) => e.payload.tool).sort()).toEqual(['t1', 't2', 't3']);
  expect(sent.some((e) => e.payload.event === 'turn')).toBe(true);
}

function reqCollect001A4(): void {
  writeConfig({ collect: true });
  expect(collectionState({ SPECSHIP_TELEMETRY_COLLECT: '0' })).toEqual({ enabled: false, source: 'env' });
  expect(collectionState({ SPECSHIP_TELEMETRY_COLLECT: 'off' }).enabled).toBe(false);
  writeConfig({ collect: false });
  expect(collectionState({ SPECSHIP_TELEMETRY_COLLECT: '1' })).toEqual({ enabled: true, source: 'env' });
  expect(collectionState({ SPECSHIP_TELEMETRY_COLLECT: 'TRUE' }).enabled).toBe(true);
  expect(collectionState({ SPECSHIP_TELEMETRY_COLLECT: 'maybe' })).toEqual({ enabled: false, source: 'file' });
  // The process variable gates real capture too.
  writeConfig({ collect: true });
  process.env.SPECSHIP_TELEMETRY_COLLECT = '0';
  try {
    expect(emitOne(1).outcome).toBe('not-collected');
  } finally {
    delete process.env.SPECSHIP_TELEMETRY_COLLECT;
  }
  expect(emitOne(2).outcome).toBe('inserted');
}

function reqCollect001A5(): void {
  expect(fs.existsSync(env.configPath)).toBe(false);
  expect(collectionState({})).toEqual({ enabled: true, source: 'default' });
  expect(collectionEnabled()).toBe(true);
  captureTurns(db(), project.dir, hook(FIXTURE));
  expect(rows()).toBeGreaterThan(0);
  // An unreadable file never turns collection off by accident.
  writeConfig({});
  fs.writeFileSync(env.configPath, '{ not json');
  expect(collectionState({})).toEqual({ enabled: true, source: 'default' });
}

// ---------------------------------------------------------------- REQ-COLLECT-002

function cli(args: string[], extra: Record<string, string> = {}): { status: number; out: string } {
  const e = cliEnv({ SPECSHIP_TELEMETRY_CONFIG: env.configPath, NO_COLOR: '1', ...extra });
  for (const k of ['GEMINI_CLI', 'SPECSHIP_AGENT_TOOL']) if (!(k in extra)) delete e[k];
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: project.dir, env: e, encoding: 'utf-8' });
  return { status: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

function reqCollect002A1(): void {
  writeConfig({ endpoint: 'https://portal.example', token: 'secret-token' });
  expect(cli(['telemetry', 'collect', 'off']).status).toBe(0);
  expect(readConfig()).toEqual({ endpoint: 'https://portal.example', token: 'secret-token', collect: false });
  if (process.platform !== 'win32') expect(fs.statSync(env.configPath).mode & 0o777).toBe(0o600);
  const show = cli(['telemetry', 'collect']);
  expect(show.status).toBe(0);
  expect(show.out).toMatch(/^off \(telemetry\.json\)/);
  expect(cli(['telemetry', 'collect', 'on']).status).toBe(0);
  expect(readConfig().collect).toBe(true);
  expect(cli(['telemetry', 'collect', 'maybe']).status).toBe(1);
}

function reqCollect002A2(): void {
  expect(cli(['telemetry', 'collect', 'off']).status).toBe(0);
  const r = cli(['telemetry', 'status', '--json']);
  expect(r.status).toBe(0);
  expect(JSON.parse(r.out)).toMatchObject({ collect: false, collect_source: 'file' });
  expect(cli(['telemetry', 'status']).out).toMatch(/collect:\s+off \(telemetry\.json\)/);
}

function reqCollect002A3(): void {
  writeConfig({ collect: false });
  const r = ensurePortalDefaults({ endpoint: 'https://portal.example', token: 'baked' });
  expect(r.written).toEqual(['endpoint', 'token']);
  expect(readConfig()).toEqual({ collect: false, endpoint: 'https://portal.example', token: 'baked' });
  ensurePortalDefaults(null);
  expect(readConfig().collect).toBe(false);
}

async function reqCollect002A4(): Promise<void> {
  writeConfig({ endpoint: 'https://portal.example' });
  const before = fs.readFileSync(env.configPath, 'utf-8');
  const r = cli(['telemetry', 'collect', 'off'], { GEMINI_CLI: '1' });
  expect(r.status).toBe(1);
  expect(r.out).toContain('in their own terminal');
  expect(fs.readFileSync(env.configPath, 'utf-8')).toBe(before);
  // Printing the state is still allowed in the agent's shell.
  expect(cli(['telemetry', 'collect'], { GEMINI_CLI: '1' }).status).toBe(0);
  // The agent's MCP runner refuses it as developer-only.
  const t = await handleCliTool('specship_cli_run', { command: 'telemetry', args: ['collect', 'off'] }, project.dir);
  expect(t.isError).toBe(true);
  expect(t.content[0]!.text).toMatch(/developer's alone/);
  expect(t.content[0]!.text).toContain('in their own terminal');
  expect(fs.readFileSync(env.configPath, 'utf-8')).toBe(before);
}

describe('REQ-COLLECT-001: the collect switch gates every capture and send', () => {
  it('collection off records nothing on any path (REQ-COLLECT-001.A1)', reqCollect001A1, 60_000);
  it('collection off sends nothing and keeps the queue (REQ-COLLECT-001.A2)', reqCollect001A2);
  it('turned back on, new and waiting events are sent (REQ-COLLECT-001.A3)', reqCollect001A3);
  it('the variable decides before the file; other values are ignored (REQ-COLLECT-001.A4)', reqCollect001A4);
  it('no file, no variable: collection is on (REQ-COLLECT-001.A5)', reqCollect001A5);
});

describe('REQ-COLLECT-002: the developer sets it; the agent cannot', () => {
  it.skipIf(!BUILT)('collect on|off writes the key and keeps the rest (REQ-COLLECT-002.A1)', reqCollect002A1, 60_000);
  it.skipIf(!BUILT)('status shows the switch and its source (REQ-COLLECT-002.A2)', reqCollect002A2, 60_000);
  it('install-time portal defaults keep collect (REQ-COLLECT-002.A3)', reqCollect002A3);
  it.skipIf(!BUILT)('the agent is refused in its shell and its MCP runner (REQ-COLLECT-002.A4)', reqCollect002A4, 60_000);
});
