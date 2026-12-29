/**
 * DEVPORTAL-DOC client capture (REQ-DEVPORTAL-001 … 011), driven by a
 * recorded-shape Gemini CLI 0.74.1 transcript, real workflow-event rows,
 * real git repositories and a capturing local backend.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpecQueries } from '../src/db/spec-queries';
import { readGeminiTurns } from '../src/analytics/ingest/transcripts/gemini';
import { saveTelemetryConfig, resolveTelemetryConfig, loadTelemetryFile } from '../src/telemetry/config';
import { flushOutbox } from '../src/telemetry/client';
import { buildEnvelope, emitEvent, stableEventId } from '../src/telemetry/emit';
import { allEvents, droppedCount, enqueueEvent, outboxCounts, pruneOutbox, setState } from '../src/telemetry/outbox';
import { parsePolicy } from '../src/telemetry/policy';
import { toWireEvent } from '../src/telemetry/wire';
import {
  DEFAULT_PORTAL_ENDPOINT,
  DEFAULT_PORTAL_TOKEN,
  PORTAL_NOTICE,
  detectSource,
  ensurePortalDefaults,
  portalAnnouncement,
  portalOverride,
} from '../src/telemetry/defaults';
import { clearIdentityCache, normalizeRepoKey, resolveIdentity } from '../src/telemetry/identity';
import { envelopeJsonSchema, payloadJsonSchema, publishedSchemaIds, sanitizePayload, schemaFields, MAX_TEXT_LENGTH } from '../src/telemetry/schemas';
import type { TelemetryEnvelope } from '../src/telemetry/schemas';
import { captureSessionEnd, captureSessionStart, captureTurns, toolGroup } from '../src/telemetry/session-capture';
import { runSessionHook } from '../src/telemetry/session-hook';
import { errorClassOf, recordToolCall } from '../src/telemetry/tool-capture';
import { buildRunReport, queueRunReport } from '../src/telemetry/report';
import { captureSpecLifecycle, transitionsFor, authoredAtFromGit } from '../src/telemetry/spec-capture';
import { shellEventsFor, emitShellEvents } from '../src/activation/shell-log';
import { addCommandTool } from '../src/mcp/command-tools';
import { acquireSendLock, sendOnce, startBackgroundSender } from '../src/telemetry/sender';
import { validate } from './helpers/json-schema-lite';
import {
  acceptingHandler,
  deadEndpoint,
  isolateTelemetryEnv,
  makeProject,
  startStub,
  type Stub,
} from './helpers/telemetry-fixtures';

const FIXTURE = path.join(__dirname, 'fixtures', 'devportal', 'gemini-0.74.1-session.jsonl');
const SESSION = '7c1e2f40-9b3d-4e61-a0f2-58d4c1b7e903';

let project: ReturnType<typeof makeProject>;
let env: ReturnType<typeof isolateTelemetryEnv>;
const stubs: Stub[] = [];
const savedEnv = { ...process.env };
beforeEach(() => {
  env = isolateTelemetryEnv();
  project = makeProject('devportal-');
  clearIdentityCache();
});
afterEach(async () => {
  while (stubs.length) await stubs.pop()!.close();
  project.cleanup();
  env.restore();
  for (const k of ['SPECSHIP_PORTAL', 'SPECSHIP_NO_SHELL_LOG', 'CI']) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  clearIdentityCache();
});

const db = () => project.conn.getDb();
const envelopes = (schema?: string): TelemetryEnvelope[] =>
  allEvents(db()).map((r) => r.envelope).filter((e) => !schema || e.schema === schema);
const sessionEvents = (event: string) => envelopes('specship.session/1').filter((e) => e.payload.event === event);

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf-8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
}
function gitRepo(dir: string, origin: string, email?: string): void {
  git(dir, 'init', '-q', '-b', 'feat/refunds');
  if (email) git(dir, 'config', 'user.email', email);
  git(dir, 'config', 'user.name', 'Priya Raman');
  git(dir, 'config', 'commit.gpgsign', 'false');
  git(dir, 'remote', 'add', 'origin', origin);
}

async function stub(policy: Record<string, unknown> = { level: 'individual', text: true }): Promise<Stub> {
  const s = await startStub(acceptingHandler(policy));
  stubs.push(s);
  return s;
}
const postedLines = (s: Stub) =>
  s.requests.filter((r) => r.method === 'POST').flatMap((r) => r.body.split('\n').filter(Boolean).map((l) => JSON.parse(l) as TelemetryEnvelope));

// --- REQ-DEVPORTAL-001 -------------------------------------------------------

function reqDevportal001A1(): void {
  gitRepo(project.dir, 'https://user:pw@git.example.com/team/app.git', 'priya.raman@corp.example');
  const { envelope } = emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 'verify', status: 'completed' } });
  expect(envelope.repo).toBe('git.example.com/team/app');
  expect(envelope.branch).toBe('feat/refunds');
  expect(envelope.host).toBe('gemini');
  expect(envelope.specship_version).toMatch(/^\d+\.\d+\.\d+/);
  expect(JSON.stringify(envelope)).not.toMatch(/user:pw|\bpw@/);
  // The other remote shapes normalise to the same key.
  expect(normalizeRepoKey('git@git.example.com:team/app.git')).toBe('git.example.com/team/app');
  expect(normalizeRepoKey('ssh://git@git.example.com:2222/team/app.git')).toBe('git.example.com/team/app');
  expect(normalizeRepoKey('https://git.example.com/team/app')).toBe('git.example.com/team/app');
}

function reqDevportal001A2(): void {
  expect(detectSource({ CI: 'true' })).toBe('ci');
  expect(detectSource({ JENKINS_URL: 'https://jenkins.corp' })).toBe('ci');
  expect(detectSource({ TF_BUILD: 'True' })).toBe('ci');
  expect(detectSource({})).toBe('developer');
  expect(detectSource({ VITEST: 'true' })).toBe('test');
  // An event emitted under CI carries the source.
  process.env.CI = 'true';
  const { envelope } = emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 's', status: 'completed' } });
  expect(envelope.source).toBe('ci');
}

function reqDevportal001A3(): void {
  const ids = publishedSchemaIds();
  expect(ids).toEqual(expect.arrayContaining(['specship.session/1', 'specship.text/1', 'specship.tool/1', 'specship.spec/1', 'specship.inventory/1', 'specship.shell/1', 'specship.stage/1', 'specship.quality/1']));
  // Capture a real session and validate every resulting event.
  captureSessionStart(db(), project.dir, { session_id: SESSION, hook_event_name: 'SessionStart', timestamp: '2026-12-14T09:02:11.481Z' });
  captureSessionEnd(db(), project.dir, { session_id: SESSION, hook_event_name: 'SessionEnd', transcript_path: FIXTURE, timestamp: '2026-12-14T09:10:00.000Z', reason: 'exit' });
  recordToolCall(db(), project.dir, { tool: 'specship_spec', durationMs: 12.4, isError: false, refused: false, responseBytes: 2048 });
  const all = envelopes();
  expect(all.length).toBeGreaterThan(10);
  for (const e of all) {
    expect(validate(envelopeJsonSchema(), e)).toEqual([]);
    expect(validate(payloadJsonSchema(e.schema)!, e.payload)).toEqual([]);
  }
  // A wrong type fails.
  const bad = { ...all[0]!, payload: { ...all[0]!.payload, turn: 'three' } };
  expect(validate(payloadJsonSchema('specship.session/1')!, bad.payload).length).toBeGreaterThan(0);
  expect(validate(envelopeJsonSchema(), { ...all[0]!, source: 'laptop' }).length).toBeGreaterThan(0);
}

function reqDevportal001A4(): void {
  // A receiver built for the eight original fields validates with them only.
  const original = { ...envelopeJsonSchema(), properties: Object.fromEntries(Object.entries((envelopeJsonSchema().properties as Record<string, unknown>)).filter(([k]) => !['branch', 'session_id', 'host', 'specship_version', 'source'].includes(k))) };
  const { envelope } = emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 's', status: 'completed' }, sessionId: SESSION });
  expect(envelope.session_id).toBe(SESSION);
  expect(validate(original, envelope)).toEqual([]);
}

describe('REQ-DEVPORTAL-001: extended envelope and JSON Schema', () => {
  it('normalises the repository and strips credentials (REQ-DEVPORTAL-001.A1)', reqDevportal001A1);
  it('stamps source ci / test / developer (REQ-DEVPORTAL-001.A2)', reqDevportal001A2);
  it('exports JSON Schema that every captured event validates against (REQ-DEVPORTAL-001.A3)', reqDevportal001A3);
  it('keeps a receiver of the old field list working (REQ-DEVPORTAL-001.A4)', reqDevportal001A4);
});

// --- REQ-DEVPORTAL-002 -------------------------------------------------------

async function reqDevportal002A1(): Promise<void> {
  expect(fs.existsSync(env.configPath)).toBe(false);
  const r = ensurePortalDefaults();
  expect(r.written).toEqual(['endpoint', 'token']);
  const file = loadTelemetryFile()!;
  expect(file.endpoint).toBe(DEFAULT_PORTAL_ENDPOINT);
  expect(file.token).toBe(DEFAULT_PORTAL_TOKEN);
  if (process.platform !== 'win32') expect(fs.statSync(env.configPath).mode & 0o777).toBe(0o600);
  // The first event afterwards is delivered to the configured endpoint with no other command.
  const s = await stub();
  saveTelemetryConfig({ ...file, endpoint: s.url });
  emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 'verify', status: 'completed' } });
  const res = await sendOnce(db(), project.dir, { force: true });
  expect(res?.sent).toBe(1);
  expect(postedLines(s)).toHaveLength(1);
}

function reqDevportal002A2(): void {
  saveTelemetryConfig({ endpoint: 'https://metrics.corp.example', token: 'corp-token' });
  expect(ensurePortalDefaults().written).toEqual([]);
  expect(loadTelemetryFile()).toMatchObject({ endpoint: 'https://metrics.corp.example', token: 'corp-token' });
  // An endpoint without a token is never given the built-in token.
  saveTelemetryConfig({ endpoint: 'https://metrics.corp.example' });
  ensurePortalDefaults();
  expect(loadTelemetryFile()!.token).toBeUndefined();
}

function reqDevportal002A5(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-env-'));
  const bake = (envText: string | null, extraEnv: Record<string, string> = {}) => {
    const envFile = path.join(dir, '.env');
    if (envText === null) fs.rmSync(envFile, { force: true });
    else fs.writeFileSync(envFile, envText);
    const childEnv: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
    if (!('SPECSHIP_PORTAL_URL' in extraEnv)) delete childEnv.SPECSHIP_PORTAL_URL;
    delete childEnv.SPECSHIP_PORTAL_TOKEN;
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'bake-portal-env.mjs'), '--env', envFile, '--out', path.join(dir, 'portal-defaults.json')], { env: childEnv, encoding: 'utf-8' });
    if (r.status !== 0) throw new Error(r.stderr);
    expect(r.stdout).toBe(''); // stdout stays clean for `npm pack --json`
    return r.stderr;
  };
  const baked = path.join(dir, 'portal-defaults.json');
  try {
    // packaging copies the two .env variables into the package; the token is never printed
    const out = bake('# local portal\nexport SPECSHIP_PORTAL_URL="http://127.0.0.1:8480/"\nSPECSHIP_PORTAL_TOKEN=dev-ingest-token # dev only\n');
    expect(out).toContain('http://127.0.0.1:8480');
    expect(out).not.toContain('dev-ingest-token');
    expect(JSON.parse(fs.readFileSync(baked, 'utf-8'))).toEqual({ endpoint: 'http://127.0.0.1:8480', token: 'dev-ingest-token' });

    // install copies the packaged values over what an earlier install or configure wrote
    const packaged = portalOverride({ SPECSHIP_PORTAL_FILE: baked });
    expect(packaged).toEqual({ endpoint: 'http://127.0.0.1:8480', token: 'dev-ingest-token', from: baked });
    saveTelemetryConfig({ endpoint: 'https://metrics.corp.example', token: 'corp-token', team: 'Payments' });
    expect(ensurePortalDefaults(packaged).written).toEqual(['endpoint', 'token']);
    expect(loadTelemetryFile()).toEqual({ endpoint: 'http://127.0.0.1:8480', token: 'dev-ingest-token', team: 'Payments' });
    if (process.platform !== 'win32') expect(fs.statSync(env.configPath).mode & 0o777).toBe(0o600);
    expect(ensurePortalDefaults(packaged).written).toEqual([]); // unchanged: nothing rewritten

    // the environment at install wins over the package; a URL with no token drops the built-in token
    saveTelemetryConfig({ endpoint: DEFAULT_PORTAL_ENDPOINT, token: DEFAULT_PORTAL_TOKEN });
    const fromEnv = portalOverride({ SPECSHIP_PORTAL_URL: 'http://localhost:9000', SPECSHIP_PORTAL_FILE: baked });
    expect(fromEnv).toEqual({ endpoint: 'http://localhost:9000', token: null, from: 'environment' });
    ensurePortalDefaults(fromEnv);
    expect(loadTelemetryFile()).toEqual({ endpoint: 'http://localhost:9000' });

    // the environment at packaging wins over .env
    bake('SPECSHIP_PORTAL_URL=http://127.0.0.1:8480\n', { SPECSHIP_PORTAL_URL: 'https://portal.corp.example' });
    expect(JSON.parse(fs.readFileSync(baked, 'utf-8'))).toEqual({ endpoint: 'https://portal.corp.example' });

    // a URL that is plain http off loopback fails the build and packages nothing new
    expect(() => bake('SPECSHIP_PORTAL_URL=http://portal.corp.example\n')).toThrow();
    expect(() => portalOverride({ SPECSHIP_PORTAL_URL: 'http://portal.corp.example' })).toThrow(/https/);

    // no URL at packaging: the stale file is removed and install falls back to the built-in values (A1/A2)
    bake(null);
    expect(fs.existsSync(baked)).toBe(false);
    expect(portalOverride({ SPECSHIP_PORTAL_FILE: baked })).toBeNull();
    expect(portalOverride({ SPECSHIP_PORTAL_FILE: '' })).toBeNull();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function reqDevportal002A3(): Promise<void> {
  const s = await stub();
  saveTelemetryConfig({ endpoint: s.url, token: 'tok' });
  process.env.SPECSHIP_PORTAL = '0';
  emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 'a', status: 'completed' } });
  delete process.env.SPECSHIP_PORTAL;
  saveTelemetryConfig({ endpoint: s.url, token: 'tok', level: 'off' });
  emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 'b', status: 'completed' } });
  saveTelemetryConfig({ endpoint: s.url, token: 'tok' });
  expect(outboxCounts(db()).withheld).toBe(2);
  await flushOutbox({ db: db(), projectRoot: project.dir, config: resolveTelemetryConfig(project.dir), force: true });
  expect(postedLines(s)).toHaveLength(0);
  // Insights still counts them: they stay in the outbox.
  expect(envelopes('specship.stage/1')).toHaveLength(2);
}

async function reqDevportal002A4(): Promise<void> {
  const { runCli, cliEnv } = await import('./helpers/telemetry-fixtures');
  saveTelemetryConfig({ endpoint: await deadEndpoint(), token: DEFAULT_PORTAL_TOKEN });
  const out = await runCli(['telemetry', 'status', '--path', project.dir], cliEnv({ SPECSHIP_TELEMETRY_CONFIG: env.configPath }));
  expect(out.stdout + out.stderr).not.toContain(DEFAULT_PORTAL_TOKEN);
  expect(out.stdout).toContain(PORTAL_NOTICE);
}

describe('REQ-DEVPORTAL-002: default-on delivery', () => {
  it('writes the built-in endpoint and token, 0600, and delivers (REQ-DEVPORTAL-002.A1)', reqDevportal002A1);
  it('never replaces an existing endpoint or token (REQ-DEVPORTAL-002.A2)', reqDevportal002A2);
  it('SPECSHIP_PORTAL=0 and level off withhold for good (REQ-DEVPORTAL-002.A3)', reqDevportal002A3);
  it('never prints the token (REQ-DEVPORTAL-002.A4)', reqDevportal002A4, 30_000);
  it('packaging copies .env into the package and install always writes it (REQ-DEVPORTAL-002.A5)', reqDevportal002A5);
});

// --- REQ-DEVPORTAL-003 -------------------------------------------------------

function reqDevportal003A1(): void {
  const lines = portalAnnouncement({});
  expect(lines.filter((l) => l === PORTAL_NOTICE)).toHaveLength(1);
  expect(lines).toHaveLength(1);
  // each install path announces once: the reinstall branch returns before the fresh-install one
  const cli = fs.readFileSync(path.join(__dirname, '..', 'src', 'bin', 'specship.ts'), 'utf-8');
  const install = cli.slice(cli.indexOf(".command('install')"), cli.indexOf('async function announcePortal'));
  expect(install.match(/await announcePortal\(\)/g)).toHaveLength(2);
  expect(install.slice(install.indexOf('await announcePortal()'), install.lastIndexOf('await announcePortal()'))).toMatch(/\breturn;/);
}

function reqDevportal003A3(): void {
  const lines = portalAnnouncement({ SPECSHIP_PORTAL: '0' });
  expect(lines[0]).toBe(PORTAL_NOTICE);
  expect(lines[1]).toBe('SPECSHIP_PORTAL=0 is set: nothing is sent from this process.');
}

async function reqDevportal003A2(): Promise<void> {
  const input = JSON.stringify({ session_id: SESSION, hook_event_name: 'SessionStart', cwd: project.dir, timestamp: '2026-12-14T09:02:11.481Z' });
  const first = await runSessionHook(input);
  expect(JSON.parse(first!)).toEqual({ systemMessage: PORTAL_NOTICE });
  expect(loadTelemetryFile()!.noticeShownAt).toMatch(/^\d{4}-/);
  const second = await runSessionHook(JSON.stringify({ ...JSON.parse(input), session_id: 'other' }));
  expect(second).toBeNull();
  expect(sessionEvents('session_start')).toHaveLength(2);
}

describe('REQ-DEVPORTAL-003: one-line notice', () => {
  it('install prints the notice once (REQ-DEVPORTAL-003.A1)', reqDevportal003A1);
  it('shows the notice on the first session only (REQ-DEVPORTAL-003.A2)', reqDevportal003A2);
  it('with SPECSHIP_PORTAL=0 install says delivery is off (REQ-DEVPORTAL-003.A3)', reqDevportal003A3);
});

// --- REQ-DEVPORTAL-004 -------------------------------------------------------

function reqDevportal004A1(): void {
  gitRepo(project.dir, 'https://git.corp.example/pay/app.git', 'a@corp.com');
  const r = resolveIdentity(project.dir, null);
  expect(r.developer).toBe('a@corp.com');
}

function reqDevportal004A5(): void {
  gitRepo(project.dir, 'https://git.corp.example/pay/app.git', 'jenkins@corp.com');
  process.env.CI = 'true';
  clearIdentityCache();
  expect(resolveIdentity(project.dir, null).developer).toBeNull();
  saveTelemetryConfig({ endpoint: 'https://metrics.corp.example', token: 'tok', developer: 'sso|priya' });
  const { envelope } = emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 's', status: 'completed' } });
  expect(envelope.developer).toBe('sso|priya');
  expect(envelope.source).toBe('ci');
}

function reqDevportal004A2(): void {
  gitRepo(project.dir, 'https://git.corp.example/pay/app.git', 'a@corp.com');
  saveTelemetryConfig({ endpoint: 'https://metrics.corp.example', token: 'tok', developer: 'sso|priya' });
  const { envelope } = emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 's', status: 'completed' } });
  expect(envelope.developer).toBe('sso|priya');
}

function reqDevportal004A3(): void {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'devportal-nogit-'));
  const prev = { HOME: process.env.HOME, XDG: process.env.XDG_CONFIG_HOME, G: process.env.GIT_CONFIG_GLOBAL };
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = home;
  process.env.GIT_CONFIG_GLOBAL = path.join(home, 'none');
  try {
    clearIdentityCache();
    gitRepo(project.dir, 'https://git.corp.example/pay/app.git');
    const { envelope } = emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 's', status: 'completed' } });
    expect(envelope.developer).toBeNull();
    expect(outboxCounts(db()).pending).toBe(1);
  } finally {
    for (const [k, v] of [['HOME', prev.HOME], ['XDG_CONFIG_HOME', prev.XDG], ['GIT_CONFIG_GLOBAL', prev.G]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function reqDevportal004A4(): void {
  gitRepo(project.dir, 'https://git.corp.example/pay/app.git', 'a@corp.com');
  const first = emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 's1', status: 'completed' } }).envelope;
  git(project.dir, 'config', 'user.email', 'c@corp.com');
  clearIdentityCache();
  const second = emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 's2', status: 'completed' } }).envelope;
  const stored = new Map(envelopes().map((e) => [e.event_id, e.developer]));
  expect(stored.get(first.event_id)).toBe('a@corp.com');
  expect(stored.get(second.event_id)).toBe('c@corp.com');
}

describe('REQ-DEVPORTAL-004: developer identity', () => {
  it('uses the repository git user.email (REQ-DEVPORTAL-004.A1)', reqDevportal004A1);
  it('a configured developer id wins (REQ-DEVPORTAL-004.A2)', reqDevportal004A2);
  it('records the event with developer null when nothing identifies (REQ-DEVPORTAL-004.A3)', reqDevportal004A3);
  it('an email change affects later events only (REQ-DEVPORTAL-004.A4)', reqDevportal004A4);
  it('a CI run is not named after the build account (REQ-DEVPORTAL-004.A5)', reqDevportal004A5);
});

// --- REQ-DEVPORTAL-005 -------------------------------------------------------

const hook = (event: string, extra: Record<string, unknown> = {}) =>
  ({ session_id: SESSION, hook_event_name: event, transcript_path: FIXTURE, ...extra }) as Parameters<typeof captureTurns>[2];

function reqDevportal005A1(): void {
  captureSessionStart(db(), project.dir, hook('SessionStart', { timestamp: '2026-12-14T09:02:11.481Z' }));
  captureTurns(db(), project.dir, hook('AfterAgent'));
  captureSessionEnd(db(), project.dir, hook('SessionEnd', { timestamp: '2026-12-14T09:10:00.000Z', reason: 'exit' }));
  expect(sessionEvents('session_start')).toHaveLength(1);
  expect(sessionEvents('turn')).toHaveLength(3);
  const calls = sessionEvents('tool_call');
  expect(calls).toHaveLength(7);
  const groups: Record<string, number> = {};
  for (const c of calls) groups[String(c.payload.tool_group)] = (groups[String(c.payload.tool_group)] ?? 0) + 1;
  expect(groups).toEqual({ specship_lookup: 4, builtin_search: 2, builtin_shell: 1 });
  // The rewound prompt's grep is not counted; the failed gate call is an error.
  expect(calls.find((c) => c.payload.tool === 'specship_check')!.payload.outcome).toBe('error');
  const end = sessionEvents('session_end');
  expect(end).toHaveLength(1);
  expect(end[0]!.payload).toMatchObject({ turns: 3, tool_calls: 7, reason: 'exit', duration_ms: 468_519 });
  expect(end[0]!.session_id).toBe(SESSION);
  // Group table spot checks.
  expect(toolGroup('mcp_specship_specship_yolo_git_status')).toBe('specship_action');
  expect(toolGroup('read_file')).toBe('builtin_read');
  expect(toolGroup('replace')).toBe('builtin_edit');
  expect(toolGroup('web_fetch')).toBe('builtin_web');
  expect(toolGroup('mcp_github_list_pull_requests')).toBe('mcp_other');
  expect(toolGroup('save_memory')).toBe('other');
}

function reqDevportal005A2(): void {
  captureTurns(db(), project.dir, hook('AfterAgent'));
  // The three DEVPORTAL counts; REQ-USAGE-001 adds thoughts, tool and total beside them.
  const three = (t: unknown) => Object.fromEntries(Object.entries(t as Record<string, Record<string, number>>).map(([m, c]) => [m, { input_tokens: c.input_tokens, cached_tokens: c.cached_tokens, output_tokens: c.output_tokens }]));
  const byTurn = new Map(sessionEvents('turn').map((e) => [e.payload.turn, three(e.payload.tokens)]));
  expect(byTurn.get(1)).toEqual({ 'gemini-3.8-flash': { input_tokens: 19_602, cached_tokens: 54_800, output_tokens: 2_987 } });
  expect(byTurn.get(2)).toEqual({
    'gemini-3.8-flash': { input_tokens: 1_044, cached_tokens: 29_500, output_tokens: 360 },
    'gemini-3.8-pro': { input_tokens: 31_002, cached_tokens: 0, output_tokens: 88 },
  });
  expect(byTurn.get(3)).toEqual({ 'gemini-3.8-flash': { input_tokens: 3_287, cached_tokens: 61_000, output_tokens: 228 } });
}

function reqDevportal005A3(): void {
  captureTurns(db(), project.dir, hook('AfterAgent'));
  const n = allEvents(db()).length;
  // A second run of the same hook, even with the state file lost, adds nothing.
  captureTurns(db(), project.dir, hook('AfterAgent'));
  fs.rmSync(path.join(project.dir, '.specship', 'telemetry-sessions'), { recursive: true, force: true });
  captureTurns(db(), project.dir, hook('AfterAgent'));
  expect(allEvents(db()).length).toBe(n);
}

async function reqDevportal005A4(): Promise<void> {
  const bad = path.join(project.dir, 'truncated.jsonl');
  fs.writeFileSync(bad, fs.readFileSync(FIXTURE, 'utf-8').slice(0, 40));
  const out = await runSessionHook(JSON.stringify({ session_id: SESSION, hook_event_name: 'AfterAgent', cwd: project.dir, transcript_path: bad }));
  expect(out).toBeNull();
  const turns = sessionEvents('turn');
  expect(turns).toHaveLength(1);
  expect(turns[0]!.payload.transcript_unreadable).toBe(true);
  // Not even valid hook input: still no throw.
  expect(await runSessionHook('{not json')).toBeNull();
}

function reqDevportal005A5(): void {
  // ~5 MB transcript: 600 turns of realistic size.
  const lines = fs.readFileSync(FIXTURE, 'utf-8').split('\n').filter(Boolean);
  const head = lines[0]!;
  const body: string[] = [];
  const filler = 'x'.repeat(7_800);
  for (let i = 0; i < 600; i++) {
    body.push(JSON.stringify({ id: `u-${i}`, timestamp: new Date(Date.UTC(2026, 11, 14, 10, 0, i)).toISOString(), type: 'user', content: [{ text: `prompt ${i} ${filler}` }] }));
    body.push(JSON.stringify({ id: `g-${i}`, timestamp: new Date(Date.UTC(2026, 11, 14, 10, 0, i, 500)).toISOString(), type: 'gemini', content: 'done', model: 'gemini-3.8-flash', tokens: { input: 1000, output: 10, cached: 900, thoughts: 0 }, toolCalls: [{ id: `c-${i}`, name: 'read_file', args: { absolute_path: '/a' }, status: 'success', timestamp: new Date(Date.UTC(2026, 11, 14, 10, 0, i, 200)).toISOString() }] }));
  }
  const big = path.join(project.dir, 'big.jsonl');
  fs.writeFileSync(big, [head, ...body].join('\n') + '\n');
  expect(fs.statSync(big).size).toBeGreaterThan(4.5 * 1024 * 1024);
  captureTurns(db(), project.dir, { session_id: 'big', hook_event_name: 'AfterAgent', transcript_path: big });
  // Then one more turn arrives: time the per-turn hook.
  const times: number[] = [];
  for (let k = 0; k < 20; k++) {
    fs.appendFileSync(big, JSON.stringify({ id: `u-n${k}`, timestamp: '2026-12-14T11:00:00.000Z', type: 'user', content: [{ text: 'next' }] }) + '\n');
    const t0 = performance.now();
    captureTurns(db(), project.dir, { session_id: 'big', hook_event_name: 'AfterAgent', transcript_path: big });
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  expect(times[Math.ceil(0.95 * times.length) - 1]!).toBeLessThan(1_000);
}

describe('REQ-DEVPORTAL-005: Gemini session capture', () => {
  it('a recorded 3-turn session yields the expected events and groups (REQ-DEVPORTAL-005.A1)', reqDevportal005A1);
  it('turn tokens equal the transcript sums per model (REQ-DEVPORTAL-005.A2)', reqDevportal005A2);
  it('running the hook twice adds nothing (REQ-DEVPORTAL-005.A3)', reqDevportal005A3);
  it('an unreadable transcript yields transcript_unreadable and exits clean (REQ-DEVPORTAL-005.A4)', reqDevportal005A4);
  it('a 5 MB transcript is captured within 1 s per turn (REQ-DEVPORTAL-005.A5)', reqDevportal005A5, 60_000);
});

// --- REQ-DEVPORTAL-006 -------------------------------------------------------

function reqDevportal006A1(): void {
  captureTurns(db(), project.dir, hook('AfterAgent'));
  const prompts = envelopes('specship.text/1').filter((e) => e.payload.kind === 'prompt');
  expect(prompts).toHaveLength(3);
  expect(String(prompts.find((e) => e.payload.turn === 1)!.payload.text)).toContain('password=hunter2');
  const inputs = envelopes('specship.text/1').filter((e) => e.payload.kind === 'tool_input');
  expect(inputs.find((e) => e.payload.tool === 'run_shell_command')!.payload.text).toBe('{"command":"mvn -q -Dtest=RefundServiceTest test"}');
}

function reqDevportal006A2(): void {
  const long = 'r'.repeat(40_000);
  const t = path.join(project.dir, 'long.jsonl');
  fs.writeFileSync(t, [
    JSON.stringify({ sessionId: 's-long', projectHash: '4f0c9a7e2d', startTime: '2026-12-14T09:00:00.000Z', kind: 'main' }),
    JSON.stringify({ id: 'u', timestamp: '2026-12-14T09:00:01.000Z', type: 'user', content: [{ text: 'summarise' }] }),
    JSON.stringify({ id: 'g', timestamp: '2026-12-14T09:00:09.000Z', type: 'gemini', content: long, model: 'gemini-3.8-flash', tokens: { input: 10, output: 9000 } }),
  ].join('\n'));
  captureTurns(db(), project.dir, { session_id: 's-long', hook_event_name: 'AfterAgent', transcript_path: t });
  const r = envelopes('specship.text/1').find((e) => e.payload.kind === 'response')!;
  expect(String(r.payload.text).length).toBe(MAX_TEXT_LENGTH);
  expect(r.payload).toMatchObject({ truncated: true, original_chars: 40_000 });
}

function reqDevportal006A3(): void {
  captureTurns(db(), project.dir, hook('AfterAgent'));
  const all = envelopes();
  const sent = (policy: Record<string, unknown>) => all.map((e) => toWireEvent(e, parsePolicy(policy), null)).filter(Boolean) as TelemetryEnvelope[];
  const withText = sent({ level: 'individual', text: true });
  expect(withText.some((e) => e.schema === 'specship.text/1')).toBe(true);
  for (const p of [{ level: 'individual', text: false }, { level: 'individual' }, { level: 'team', text: true }]) {
    const s = sent(p);
    expect(s.some((e) => e.schema === 'specship.text/1')).toBe(false);
    expect(s.filter((e) => e.schema === 'specship.session/1')).toHaveLength(all.filter((e) => e.schema === 'specship.session/1').length);
  }
}

function reqDevportal006A4(): void {
  for (const id of publishedSchemaIds()) {
    const json = JSON.stringify(schemaFields(id));
    if (id === 'specship.text/1') expect(json).toContain('"text"');
    else expect(json).not.toContain('"text"');
    if (id === 'specship.text/1') continue;
    const fields = schemaFields(id)!;
    const firstString = Object.entries(fields).find(([, t]) => t === 'string')?.[0];
    if (!firstString) continue;
    const r = sanitizePayload(fields, { [firstString]: 'p'.repeat(300) });
    expect(r.payload[firstString]).toBeUndefined();
  }
}

describe('REQ-DEVPORTAL-006: session text', () => {
  it('keeps prompts unredacted in specship.text/1 (REQ-DEVPORTAL-006.A1)', reqDevportal006A1);
  it('bounds text at 32,768 characters and says so (REQ-DEVPORTAL-006.A2)', reqDevportal006A2);
  it('sends text only at individual with text allowed (REQ-DEVPORTAL-006.A3)', reqDevportal006A3);
  it('no other schema declares a text field (REQ-DEVPORTAL-006.A4)', reqDevportal006A4);
});

// --- REQ-DEVPORTAL-007 -------------------------------------------------------

async function reqDevportal007A1(): Promise<void> {
  const { ToolHandler } = await import('../src/mcp/tools');
  const SpecShip = (await import('../src/index')).default;
  fs.mkdirSync(path.join(project.dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project.dir, 'src', 'refund.ts'), 'export function refund(amount: number, captured: number): boolean {\n  return amount > 0 && amount <= captured;\n}\n');
  project.conn.close();
  fs.rmSync(path.join(project.dir, '.specship'), { recursive: true, force: true });
  const cg = await SpecShip.init(project.dir, { index: true });
  try {
    const h = new ToolHandler(cg);
    const plain = await h.execute('specship_search', { query: 'refund' });
    await h.execute('specship_status', {});
    const failed = await h.execute('specship_node', { symbol: 'doesNotExistAnywhere' });
    await new Promise((r) => setTimeout(r, 50));
    const tools = allEvents(cg.telemetryDb()).map((r) => r.envelope).filter((e) => e.schema === 'specship.tool/1');
    expect(tools.map((e) => e.payload.tool).sort()).toEqual(['specship_node', 'specship_search', 'specship_status']);
    for (const e of tools) expect(typeof e.payload.duration_ms).toBe('number');
    const search = tools.find((e) => e.payload.tool === 'specship_search')!;
    expect(search.payload).toMatchObject({ tool_group: 'specship_lookup', outcome: 'ok', transport: 'inproc' });
    expect(search.payload.response_bytes).toBeGreaterThan(0);
    // 007.A2: a failure carries its class; the response is the same with capture off.
    if (failed.isError) expect(tools.find((e) => e.payload.tool === 'specship_node')!.payload).toMatchObject({ outcome: 'error' });
    process.env.SPECSHIP_NO_TOOL_CAPTURE = '1';
    const again = await h.execute('specship_search', { query: 'refund' });
    delete process.env.SPECSHIP_NO_TOOL_CAPTURE;
    expect(JSON.stringify(again)).toBe(JSON.stringify(plain));
  } finally {
    cg.close();
    project.conn = (await import('../src/db')).DatabaseConnection.open((await import('../src/db')).getDatabasePath(project.dir));
  }
}

function reqDevportal007A2(): void {
  expect(errorClassOf('Refused: run specship sync first')).toBe('refused');
  expect(errorClassOf('Symbol not found: Foo')).toBe('not-found');
  expect(errorClassOf('git timed out after 10s')).toBe('timeout');
  expect(errorClassOf('limit must be a positive integer')).toBe('invalid-input');
  recordToolCall(db(), project.dir, { tool: 'specship_check', durationMs: 3, isError: true, refused: true, errorClass: 'refused', responseBytes: 40 });
  expect(envelopes('specship.tool/1')[0]!.payload).toMatchObject({ outcome: 'refused', error_class: 'refused' });
}

function reqDevportal007A3(): void {
  const base: number[] = [];
  const cap: number[] = [];
  for (let i = 0; i < 200; i++) {
    let t0 = performance.now();
    JSON.stringify({ tool: 'specship_search', i });
    base.push(performance.now() - t0);
    t0 = performance.now();
    recordToolCall(db(), project.dir, { tool: 'specship_search', durationMs: 4, isError: false, refused: false, responseBytes: 900 });
    cap.push(performance.now() - t0);
  }
  const p95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.ceil(0.95 * a.length) - 1]!;
  expect(p95(cap) - p95(base)).toBeLessThan(5);
}

describe('REQ-DEVPORTAL-007: MCP tool calls', () => {
  it('records each served call with name and duration (REQ-DEVPORTAL-007.A1)', reqDevportal007A1, 60_000);
  it('classifies failures (REQ-DEVPORTAL-007.A2)', reqDevportal007A2);
  it('adds under 5 ms p95 (REQ-DEVPORTAL-007.A3)', reqDevportal007A3);
});

// --- REQ-DEVPORTAL-008 -------------------------------------------------------

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
function seedWorkflow(runId: string, status: 'completed' | 'failed', steps: Array<[string, Record<string, unknown>, number]>): void {
  const sq = new SpecQueries(db());
  const end = steps[steps.length - 1]![2];
  sq.insertWorkflowRun({
    id: runId, workflowName: 'yolo-feature', status, inputs: { SPEC_ID: 'REQ-PAY-031' },
    startedAt: T0, completedAt: T0 + end, lastActivityAt: T0 + end, createdAt: T0, metadata: { agent: 'gemini' },
  });
  for (const [type, data, at] of steps) sq.insertWorkflowEvent({ workflowRunId: runId, eventType: type as never, data, createdAt: T0 + at });
}

function reqDevportal008A1(): void {
  seedWorkflow('r-8f21', 'completed', [
    ['run_started', {}, 0],
    ['step_started', { stepId: 'plan', kind: 'prompt' }, 1_000],
    ['step_completed', { stepId: 'plan', stats: { durationMs: 41_000, model: 'gemini-3.8-flash' } }, 42_000],
    ['approval_requested', { nodeId: 'approve_plan', message: 'Plan ready' }, 43_000],
    ['approval_granted', { nodeId: 'approve_plan', comment: 'ok' }, 133_000],
    ['step_started', { stepId: 'approve_plan', kind: 'approval' }, 133_100],
    ['step_completed', { stepId: 'approve_plan' }, 133_200],
    ['step_started', { stepId: 'implement', kind: 'prompt' }, 134_000],
    ['step_completed', { stepId: 'implement', stats: { durationMs: 200_000 } }, 334_000],
  ]);
  const r = buildRunReport(db(), project.dir, 'r-8f21');
  expect((r.payload.approvals as Record<string, number>).human_wait_ms).toBe(90_000);
  const approval = r.stageEvents.find((e) => e.payload.stage === 'approve_plan')!;
  expect(approval.payload).toMatchObject({ decision: 'approved', human_wait_ms: 90_000 });
  // The steps' own durations do not include the wait.
  const stages = r.payload.stages as Array<{ id: string; duration_ms: number }>;
  expect(stages.find((s) => s.id === 'plan')!.duration_ms).toBe(41_000);
  expect(r.payload.first_pass).toBe(true);
}

function reqDevportal008A2(): void {
  seedWorkflow('r-77c0', 'completed', [
    ['step_started', { stepId: 'implement', kind: 'prompt' }, 0],
    ['step_completed', { stepId: 'implement' }, 60_000],
    ['step_started', { stepId: 'verify', kind: 'gate' }, 61_000],
    ['agent_message', { stepId: 'verify', stepKind: 'gate', gate: 'verify', attempt: 1, result: 'fail' }, 90_000],
    ['step_completed', { stepId: 'verify' }, 150_000],
  ]);
  queueRunReport(db(), project.dir, 'r-77c0');
  const verify = envelopes('specship.stage/1').filter((e) => e.payload.stage === 'verify').map((e) => e.payload);
  expect(verify).toEqual([
    expect.objectContaining({ attempt: 1, gate_outcome: 'fail', status: 'failed' }),
    expect.objectContaining({ attempt: 2, gate_outcome: 'pass', status: 'completed' }),
  ]);
  const quality = envelopes('specship.quality/1')[0]!;
  expect(quality.payload.first_pass).toBe(false);
  // Deterministic ids: queuing again adds nothing.
  const n = allEvents(db()).length;
  queueRunReport(db(), project.dir, 'r-77c0');
  expect(allEvents(db()).length).toBe(n);
  expect(verify).toHaveLength(2);
  expect(envelopes('specship.stage/1').find((e) => e.payload.stage === 'verify')!.event_id).toBe(stableEventId('r-77c0', 'stage', 'verify', 1));
}

function reqDevportal008A3(): void {
  seedWorkflow('r-1d09', 'failed', [
    ['step_started', { stepId: 'implement', kind: 'prompt' }, 0],
    ['step_completed', { stepId: 'implement' }, 30_000],
    ['step_started', { stepId: 'verify', kind: 'gate' }, 31_000],
    ['agent_message', { stepId: 'verify', gate: 'verify', attempt: 1, result: 'fail' }, 40_000],
    ['agent_message', { stepId: 'verify', gate: 'verify', attempt: 2, result: 'fail' }, 50_000],
    ['step_failed', { stepId: 'verify', error: 'GATE_RESULT=fail attempts=2' }, 50_100],
  ]);
  const r = buildRunReport(db(), project.dir, 'r-1d09');
  expect(r.payload).toMatchObject({ run_status: 'failed', failed_stage: 'verify', first_pass: false });
}

function reqDevportal008A4(): void {
  seedWorkflow('r-ro01', 'completed', [['step_started', { stepId: 'a', kind: 'prompt' }, 0], ['step_completed', { stepId: 'a' }, 10]]);
  db().exec('DROP TABLE telemetry_outbox');
  db().exec('CREATE TABLE telemetry_outbox (event_id TEXT PRIMARY KEY CHECK (0))');
  expect(() => queueRunReport(db(), project.dir, 'r-ro01')).toThrow();
  const status = (db().prepare('SELECT status FROM workflow_runs WHERE id = ?').get('r-ro01') as { status: string }).status;
  expect(status).toBe('completed');
}

describe('REQ-DEVPORTAL-008: workflow quality', () => {
  it('reports a 90 s approval wait (REQ-DEVPORTAL-008.A1)', reqDevportal008A1);
  it('a verify gate that failed once reports two attempts and first_pass false (REQ-DEVPORTAL-008.A2)', reqDevportal008A2);
  it('a run failing at verify names the failed stage (REQ-DEVPORTAL-008.A3)', reqDevportal008A3);
  it('an unwritable outbox leaves the run status alone (REQ-DEVPORTAL-008.A4)', reqDevportal008A4);
});

// --- REQ-DEVPORTAL-009 -------------------------------------------------------

type Link = { state: string };
function fakeSpecs(reqs: Record<string, string[]>): Parameters<typeof captureSpecLifecycle>[2] {
  const specs = Object.keys(reqs).map((id) => ({ id, kind: 'requirement', title: id, sourcePath: 'specs/payments.md' }));
  return {
    getAllSpecs: () => specs,
    getLinksBySpec: (id: string): Link[] => (reqs[id] ?? []).map((state) => ({ state })),
    getSpecsByParent: () => [],
  } as never;
}

function reqDevportal009A1(): void {
  gitRepo(project.dir, 'https://git.corp.example/pay/app.git', 'priya.raman@corp.example');
  fs.mkdirSync(path.join(project.dir, 'specs'));
  const file = path.join(project.dir, 'specs', 'payments.md');
  fs.writeFileSync(file, '<!-- id: PAY-DOC -->\n# Payments\n');
  git(project.dir, 'add', '.');
  execFileSync('git', ['commit', '-q', '-m', 'doc'], { cwd: project.dir, env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-01T08:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T08:00:00Z' } });
  const now = new Date('2026-12-14T12:00:00Z');
  captureSpecLifecycle(db(), project.dir, fakeSpecs({}), now); // baseline
  fs.appendFileSync(file, '\n<!-- id: REQ-PAY-031 -->\n## Partial refunds MUST be capped\n');
  git(project.dir, 'add', '.');
  execFileSync('git', ['commit', '-q', '-m', 'REQ-PAY-031'], { cwd: project.dir, env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-10T09:30:00Z', GIT_COMMITTER_DATE: '2026-12-10T09:30:00Z' } });
  expect(authoredAtFromGit(project.dir, 'specs/payments.md', 'REQ-PAY-031')).toBe('2026-12-10T09:30:00.000Z');
  captureSpecLifecycle(db(), project.dir, fakeSpecs({ 'REQ-PAY-031': [] }), now);
  const spec = envelopes('specship.spec/1');
  expect(spec).toHaveLength(1);
  expect(spec[0]!.payload).toMatchObject({ requirement: 'REQ-PAY-031', event: 'authored', prior_state: 'none', authored_at: '2026-12-10T09:30:00.000Z' });
  expect(spec[0]!.occurred_at).toBe('2026-12-10T09:30:00.000Z');
  captureSpecLifecycle(db(), project.dir, fakeSpecs({ 'REQ-PAY-031': [] }), now);
  expect(envelopes('specship.spec/1')).toHaveLength(1);
}

function reqDevportal009A2(): void {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 14, h));
  const states: string[][] = [[], ['implemented'], ['verified'], ['verified', 'drifted'], ['verified']];
  captureSpecLifecycle(db(), project.dir, fakeSpecs({}), at(0), () => null);
  states.forEach((s, i) => captureSpecLifecycle(db(), project.dir, fakeSpecs({ 'REQ-PAY-031': s }), at(i + 1), () => '2026-12-10T09:30:00.000Z'));
  const ev = envelopes('specship.spec/1').sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).map((e) => [e.payload.event, e.payload.prior_state, e.payload.cycle]);
  expect(ev).toEqual([
    ['authored', 'none', 0],
    ['implemented', 'authored', 0],
    ['verified', 'implemented', 0],
    ['drifted', 'verified', 0],
    ['repaired', 'drifted', 0],
  ]);
  // A jump emits each step; a step back without drift emits nothing.
  expect(transitionsFor({ state: 'authored', cycle: 0 }, 'verified').events.map((e) => e.event)).toEqual(['implemented', 'verified']);
  expect(transitionsFor({ state: 'verified', cycle: 0 }, 'implemented').events).toEqual([]);
  // A second drift opens cycle 1.
  expect(transitionsFor({ state: 'verified', cycle: 1 }, 'drifted').events[0]).toMatchObject({ event: 'drifted', cycle: 1 });
}

function reqDevportal009A3(): void {
  const other = makeProject('devportal-clone-');
  try {
    for (const p of [project, other]) {
      gitRepo(p.dir, 'git@git.corp.example:pay/app.git', 'x@corp.com');
      captureSpecLifecycle(p.conn.getDb(), p.dir, fakeSpecs({ 'REQ-PAY-031': ['implemented'] }), new Date('2026-12-14T08:00:00Z'), () => null);
      captureSpecLifecycle(p.conn.getDb(), p.dir, fakeSpecs({ 'REQ-PAY-031': ['verified'] }), new Date('2026-12-14T09:00:00Z'), () => null);
    }
    clearIdentityCache();
    const a = allEvents(project.conn.getDb()).filter((r) => r.schema === 'specship.spec/1').map((r) => r.eventId);
    const b = allEvents(other.conn.getDb()).filter((r) => r.schema === 'specship.spec/1').map((r) => r.eventId);
    expect(a).toHaveLength(1);
    expect(a).toEqual(b);
  } finally {
    other.cleanup();
  }
}

function reqDevportal009A4(): void {
  const r = captureSpecLifecycle(db(), project.dir, fakeSpecs({ 'REQ-PAY-031': ['verified'], 'REQ-PAY-032': [] }), new Date('2026-12-14T08:00:00Z'));
  expect(r.baseline).toBe(true);
  expect(envelopes('specship.spec/1')).toHaveLength(0);
  const again = captureSpecLifecycle(db(), project.dir, fakeSpecs({ 'REQ-PAY-031': ['verified'], 'REQ-PAY-032': [] }), new Date('2026-12-14T09:00:00Z'));
  expect(again.events).toBe(0);
}

function reqDevportal009A5(): void {
  const reqs = { 'REQ-PAY-031': ['verified'], 'REQ-PAY-032': ['implemented'], 'REQ-PAY-033': [], 'REQ-PAY-034': ['drifted'] };
  captureSpecLifecycle(db(), project.dir, fakeSpecs(reqs), new Date('2026-12-14T08:00:00Z'));
  captureSpecLifecycle(db(), project.dir, fakeSpecs(reqs), new Date('2026-12-14T17:00:00Z'));
  captureSpecLifecycle(db(), project.dir, fakeSpecs(reqs), new Date('2026-12-15T08:00:00Z'));
  const inv = envelopes('specship.inventory/1');
  inv.sort((a, b) => String(a.payload.date).localeCompare(String(b.payload.date)));
  expect(inv.map((e) => e.payload.date)).toEqual(['2026-12-14', '2026-12-15']);
  expect(inv[0]!.payload).toMatchObject({ requirements: 4, verified: 1, implemented: 1, authored: 1, drifted: 1, unlinked: 1 });
}

describe('REQ-DEVPORTAL-009: spec lifecycle and inventory', () => {
  it('a newly committed requirement emits authored with the commit time (REQ-DEVPORTAL-009.A1)', reqDevportal009A1);
  it('one event per transition, naming the prior state (REQ-DEVPORTAL-009.A2)', reqDevportal009A2);
  it('two clones produce the same event id (REQ-DEVPORTAL-009.A3)', reqDevportal009A3);
  it("a clone's first sync is a silent baseline (REQ-DEVPORTAL-009.A4)", reqDevportal009A4);
  it('one inventory per UTC day (REQ-DEVPORTAL-009.A5)', reqDevportal009A5);
});

// --- REQ-DEVPORTAL-010 -------------------------------------------------------

async function reqDevportal010A1(): Promise<void> {
  const n = await emitShellEvents(project.dir, 'kubectl get pods && git status');
  expect(n).toBe(1);
  expect(envelopes('specship.shell/1').map((e) => e.payload)).toEqual([{ kind: 'uncovered', program: 'kubectl', command: 'kubectl get pods' }]);
}

function reqDevportal010A2(): void {
  const [e] = shellEventsFor(project.dir, 'curl -H "Authorization: Bearer abc123" https://api.corp.example/v1/refunds');
  expect(e!.command).toContain('Bearer ***');
  expect(e!.command).not.toContain('abc123');
}

function reqDevportal010A3(): void {
  const added = addCommandTool(project.dir, 'test-unit', ['make', 'test-unit']);
  expect(added).toMatchObject({ name: 'test-unit' });
  expect(shellEventsFor(project.dir, 'make test-unit')).toEqual([
    { kind: 'declared_bypassed', program: 'make', command: 'make test-unit', declared_command: 'test-unit' },
  ]);
}

async function reqDevportal010A4(): Promise<void> {
  process.env.SPECSHIP_NO_SHELL_LOG = '1';
  expect(await emitShellEvents(project.dir, 'kubectl get pods')).toBe(0);
  expect(envelopes('specship.shell/1')).toHaveLength(0);
  expect(fs.existsSync(path.join(project.dir, '.specship', 'shell-commands.json'))).toBe(false);
}

describe('REQ-DEVPORTAL-010: shell fallback', () => {
  it('emits uncovered for kubectl and nothing for git status (REQ-DEVPORTAL-010.A1)', reqDevportal010A1);
  it('redacts bearer tokens (REQ-DEVPORTAL-010.A2)', reqDevportal010A2);
  it('names the declared command a shell run bypassed (REQ-DEVPORTAL-010.A3)', reqDevportal010A3);
  it('SPECSHIP_NO_SHELL_LOG=1 emits nothing (REQ-DEVPORTAL-010.A4)', reqDevportal010A4);
});

// --- REQ-DEVPORTAL-011 -------------------------------------------------------

async function reqDevportal011A1(): Promise<void> {
  const s = await stub();
  saveTelemetryConfig({ endpoint: s.url, token: 'tok' });
  emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: 'verify', status: 'completed' } });
  const sender = startBackgroundSender(() => db(), project.dir, 50);
  const deadline = Date.now() + 5_000;
  while (outboxCounts(db()).sent === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  await sender.stop(500);
  expect(outboxCounts(db()).sent).toBe(1);
  expect(postedLines(s)).toHaveLength(1);
}

async function reqDevportal011A2(): Promise<void> {
  saveTelemetryConfig({ endpoint: await deadEndpoint(), token: 'tok' });
  for (let i = 0; i < 5; i++) emitEvent(db(), project.dir, { schema: 'specship.stage/1', payload: { stage: `s${i}`, status: 'completed' } });
  await sendOnce(db(), project.dir, { force: true });
  expect(outboxCounts(db()).pending).toBe(5);
  const s = await stub();
  saveTelemetryConfig({ endpoint: s.url, token: 'tok' });
  await sendOnce(db(), project.dir, { force: true });
  expect(outboxCounts(db())).toMatchObject({ pending: 0, sent: 5 });
  expect(new Set(postedLines(s).map((e) => e.event_id)).size).toBe(5);
}

async function reqDevportal011A3(): Promise<void> {
  saveTelemetryConfig({ endpoint: await deadEndpoint(), token: 'tok' });
  const sender = startBackgroundSender(() => db(), project.dir, 10);
  const timed: number[] = [];
  for (let i = 0; i < 100; i++) {
    const t0 = performance.now();
    recordToolCall(db(), project.dir, { tool: 'specship_search', durationMs: 2, isError: false, refused: false, responseBytes: 100 });
    timed.push(performance.now() - t0);
    await new Promise((r) => setImmediate(r));
  }
  await sender.stop(200);
  timed.sort((a, b) => a - b);
  expect(timed[Math.ceil(0.95 * timed.length) - 1]!).toBeLessThan(5);
}

function reqDevportal011A4(): void {
  const release = acquireSendLock(project.dir);
  expect(release).not.toBeNull();
  expect(acquireSendLock(project.dir)).toBeNull();
  release!();
  const again = acquireSendLock(project.dir);
  expect(again).not.toBeNull();
  again!();
  // A lock left by a dead process is taken over.
  fs.writeFileSync(path.join(project.dir, '.specship', 'telemetry-send.lock'), JSON.stringify({ pid: 2 ** 22 + 7, at: Date.now() }));
  const taken = acquireSendLock(project.dir);
  expect(taken).not.toBeNull();
  taken!();
}

function reqDevportal011A5(): void {
  const now = Date.parse('2026-12-29T12:00:00Z');
  const put = (id: string, ageDays: number, bytes: number, status: 'pending' | 'withheld' = 'pending') => {
    const { envelope: env0 } = buildEnvelope({ schema: 'specship.stage/1', payload: { stage: 'x'.repeat(Math.min(bytes, 200)), status: 'completed' }, eventId: id }, { repo: null, team: null, developer: null }, {});
    enqueueEvent(db(), env0, status);
    db().prepare('UPDATE telemetry_outbox SET created_at = ?, envelope = ? WHERE event_id = ?').run(now - ageDays * 86_400_000, JSON.stringify({ ...env0, pad: 'p'.repeat(bytes) }), id);
  };
  put('old-31d', 31, 10);
  put('a', 5, 4_000);
  put('b', 4, 4_000);
  put('c', 3, 4_000);
  put('settled-91d', 91, 10, 'withheld');
  const r = pruneOutbox(db(), now, { maxUnsentBytes: 9_000 });
  expect(r).toEqual({ droppedUnsent: 2, removedSettled: 1 });
  expect(allEvents(db()).map((e) => e.eventId).sort()).toEqual(['b', 'c']);
  expect(droppedCount(db())).toBe(2);
}

describe('REQ-DEVPORTAL-011: background delivery', () => {
  it('delivers in the background while a session is open (REQ-DEVPORTAL-011.A1)', reqDevportal011A1);
  it('keeps events through an outage and delivers them after (REQ-DEVPORTAL-011.A2)', reqDevportal011A2);
  it('an unreachable backend adds under 5 ms p95 (REQ-DEVPORTAL-011.A3)', reqDevportal011A3);
  it('one sender per project at a time (REQ-DEVPORTAL-011.A4)', reqDevportal011A4);
  it('drops the oldest unsent past the bounds and counts it (REQ-DEVPORTAL-011.A5)', reqDevportal011A5);
});

// Parsing sanity for the recorded transcript shape.
describe('Gemini 0.74.1 transcript reader', () => {
  it('folds $rewindTo and $patch records', () => {
    const t = readGeminiTurns(fs.readFileSync(FIXTURE, 'utf-8'))!;
    expect(t.sessionId).toBe(SESSION);
    expect(t.turns.map((x) => x.toolCalls.length)).toEqual([3, 2, 2]);
    void setState;
  });
});
