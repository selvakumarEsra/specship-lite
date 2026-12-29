/**
 * USAGE-DOC: raw events detailed enough to count active usage, authored specs
 * and tokens by requirement and lifecycle phase.
 *
 * Driven by the recorded Gemini 0.74.1 session fixture, real work.json files,
 * a git repository with authored commits, a real index sync, real
 * buildRunReport output and the built CLI. Every event produced is validated
 * against the exported JSON Schemas.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { SpecShip } from '../src';
import { DatabaseConnection, getDatabasePath } from '../src/db';
import { SpecQueries } from '../src/db/spec-queries';
import type { Spec } from '../src/types';
import { allEvents } from '../src/telemetry/outbox';
import { captureSessionEnd, captureTurns, attributeTurn, sumTokens, type TokenMap } from '../src/telemetry/session-capture';
import { buildRunReport, queueRunReport } from '../src/telemetry/report';
import { computeFigures, runTokensByModel } from '../src/telemetry/metrics';
import { payloadJsonSchema, publishedSchemaIds, type TelemetryEnvelope } from '../src/telemetry/schemas';
import { recordCliCommand, recordsCommand } from '../src/telemetry/cli-capture';
import { validate } from './helpers/json-schema-lite';
import { isolateTelemetryEnv, makeProject } from './helpers/telemetry-fixtures';

const FIXTURE = path.join(__dirname, 'fixtures', 'devportal', 'gemini-0.74.1-session.jsonl');
const SESSION = '7c1e2f40-9b3d-4e61-a0f2-58d4c1b7e903';
const CLI = path.join(__dirname, '..', 'dist', 'bin', 'specship.js');

let project: ReturnType<typeof makeProject>;
let env: ReturnType<typeof isolateTelemetryEnv>;
beforeEach(() => {
  env = isolateTelemetryEnv();
  project = makeProject('usage-');
});
afterEach(() => {
  project.cleanup();
  env.restore();
});

const db = () => project.conn.getDb();
const envelopes = (schema?: string): TelemetryEnvelope[] =>
  allEvents(db()).map((r) => r.envelope).filter((e) => !schema || e.schema === schema);
const turnEvents = () => envelopes('specship.session/1').filter((e) => e.payload.event === 'turn').sort((a, b) => Number(a.payload.turn) - Number(b.payload.turn));
const hook = (transcript: string, name = 'AfterAgent') => ({ session_id: SESSION, transcript_path: transcript, hook_event_name: name });

/** Every event in the outbox validates against its exported schema (REQ-USAGE-006.A2). */
function expectAllValid(events: TelemetryEnvelope[] = envelopes()): void {
  for (const e of events) expect(validate(payloadJsonSchema(e.schema)!, e.payload), `${e.schema} ${JSON.stringify(e.payload)}`).toEqual([]);
}

function writeWork(state: Record<string, unknown> | string): void {
  const f = path.join(project.dir, '.specship', 'session', 'work.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof state === 'string' ? state : JSON.stringify({ approvals: [], planFiles: [], scopeExpansion: [], bypasses: [], history: [], ...state }));
}

function spec(id: string, kind: Spec['kind'], parentId?: string): Spec {
  return { id, kind, title: id, body: '', format: 'markdown', sourcePath: 'specs/payments.md', parentId, contentHash: id, createdAt: 0, updatedAt: 0 } as Spec;
}

/** A small Gemini session: one turn per entry, with its tool calls and tokens. */
function transcript(turns: Array<{ calls?: Array<{ name: string; args: Record<string, unknown> }>; tokens?: Record<string, number>; at?: number }>): string {
  const t0 = Date.parse('2026-12-14T09:00:00.000Z');
  const messages: unknown[] = [];
  turns.forEach((t, i) => {
    const at = t.at ?? t0 + i * 60_000;
    messages.push({ id: `u${i}`, type: 'user', content: [{ text: `prompt ${i}` }], timestamp: new Date(at).toISOString() });
    messages.push({
      id: `g${i}`, type: 'gemini', model: 'gemini-3.8-flash', content: 'ok', timestamp: new Date(at + 5_000).toISOString(),
      tokens: t.tokens ?? { input: 100, output: 10, cached: 0 },
      toolCalls: (t.calls ?? []).map((c, j) => ({ id: `c${i}-${j}`, name: c.name, args: c.args, status: 'success', timestamp: new Date(at + 1_000).toISOString() })),
    });
  });
  const f = path.join(project.dir, `t-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(f, JSON.stringify({ sessionId: SESSION, startTime: new Date(t0).toISOString(), messages }));
  return f;
}

/** The fixture's per-turn token sums, computed from its raw lines (not through the reader). */
function fixtureTurnTokens(): Array<Record<string, Record<string, number>>> {
  const turns: Array<Record<string, Record<string, number>>> = [];
  const ids: string[] = [];
  for (const line of fs.readFileSync(FIXTURE, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    const m = JSON.parse(line) as Record<string, any>;
    // A rewind discards the named prompt and everything after it.
    if (typeof m.$rewindTo === 'string') {
      const at = ids.indexOf(m.$rewindTo);
      if (at >= 0) { turns.splice(at); ids.splice(at); }
      continue;
    }
    if (m.type === 'user') {
      const text = JSON.stringify(m.content);
      if (!text.includes('<session_context>')) { turns.push({}); ids.push(m.id); }
      continue;
    }
    if (m.type !== 'gemini' || !m.tokens || turns.length === 0) continue;
    const t = (turns[turns.length - 1]![m.model] ??= { input_tokens: 0, cached_tokens: 0, output_tokens: 0, thoughts_tokens: 0, tool_tokens: 0, total_tokens: 0 });
    t.input_tokens! += m.tokens.input - m.tokens.cached;
    t.cached_tokens! += m.tokens.cached;
    t.output_tokens! += m.tokens.output + m.tokens.thoughts;
    t.thoughts_tokens! += m.tokens.thoughts;
    t.tool_tokens! += m.tokens.tool;
    t.total_tokens! += m.tokens.total;
  }
  return turns;
}

// ----------------------------------------------------------------- REQ-USAGE-001

function reqUsage001A1(): void {
  captureTurns(db(), project.dir, hook(FIXTURE));
  const expected = fixtureTurnTokens();
  const turns = turnEvents();
  expect(turns).toHaveLength(expected.length);
  turns.forEach((e, i) => expect(e.payload.tokens, `turn ${i + 1}`).toEqual(expected[i]));
  // Spot check against the hand sum: turn 1 is three flash responses.
  expect((turns[0]!.payload.tokens as TokenMap)['gemini-3.8-flash']).toEqual({
    input_tokens: 19_602, cached_tokens: 54_800, output_tokens: 2_987, thoughts_tokens: 1_292, tool_tokens: 0, total_tokens: 77_389,
  });
  expectAllValid();
}

function reqUsage001A2(): void {
  captureSessionEnd(db(), project.dir, hook(FIXTURE, 'SessionEnd'));
  const end = envelopes('specship.session/1').find((e) => e.payload.event === 'session_end')!;
  expect(end.payload.tokens).toEqual(sumTokens(turnEvents().map((e) => e.payload.tokens as TokenMap)));
  expect(Object.keys(end.payload.tokens as object).sort()).toEqual(['gemini-3.8-flash', 'gemini-3.8-pro']);
  expectAllValid();
}

function reqUsage001A3(): void {
  captureTurns(db(), project.dir, hook(transcript([{ tokens: { input: 500, output: 40, cached: 100 } }])));
  expect(turnEvents()[0]!.payload.tokens).toEqual({ 'gemini-3.8-flash': { input_tokens: 400, cached_tokens: 100, output_tokens: 40 } });
}

function reqUsage001A4(): void {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'devportal', 'figures-fixture.json'), 'utf-8'));
  const f = computeFigures(fixture.events, { from: new Date(fixture.window.from), to: new Date(fixture.window.to), prices: fixture.prices });
  expect(f.cost.total_cost).toBeCloseTo(fixture.expected.cost.total_cost, 9);
  expect(f.cost.cost_per_run.value).toBeCloseTo(fixture.expected.cost.cost_per_run.value, 9);
  expect(f.cost.unpriced_models).toEqual(fixture.expected.cost.unpriced_models);
}

const MODELS = ['gemini-3.8-flash', 'gemini-3.8-pro', 'gemini-3.8-lite'];
const FIELDS = ['input_tokens', 'output_tokens', 'cached_tokens', 'thoughts_tokens', 'tool_tokens', 'total_tokens'] as const;
const countsArb = fc
  .record(Object.fromEntries(FIELDS.map((f) => [f, fc.option(fc.integer({ min: 0, max: 10_000_000 }), { nil: undefined })])) as Record<string, fc.Arbitrary<number | undefined>>)
  .map((c) => {
    const o = Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)) as Record<string, number>;
    if (o.thoughts_tokens !== undefined && o.output_tokens !== undefined && o.thoughts_tokens > o.output_tokens) o.thoughts_tokens = o.output_tokens;
    return o;
  });
const turnArb = fc.dictionary(fc.constantFrom(...MODELS), countsArb, { minKeys: 1, maxKeys: 3 });

/** REQ-USAGE-001.P1: session totals are the per-model sums of the turns. */
function sumTokensIsPerModelSum(): void {
  fc.assert(
    fc.property(fc.array(turnArb, { maxLength: 20 }), (turns) => {
      const sum = sumTokens(turns as TokenMap[]);
      for (const m of MODELS) {
        for (const f of FIELDS) {
          const present = turns.filter((t) => t[m]?.[f] !== undefined);
          const got = sum[m]?.[f];
          if (present.length === 0) expect(got).toBeUndefined();
          else expect(got).toBe(present.reduce((n, t) => n + t[m]![f]!, 0));
        }
        const r = sum[m];
        if (r?.thoughts_tokens !== undefined && r.output_tokens !== undefined) {
          const paired = turns.every((t) => !t[m] || (t[m]!.thoughts_tokens === undefined) || t[m]!.output_tokens !== undefined);
          if (paired) expect(r.thoughts_tokens).toBeLessThanOrEqual(r.output_tokens);
        }
      }
    }),
  );
}

// ----------------------------------------------------------------- REQ-USAGE-002

function reqUsage002A1(): void {
  new SpecQueries(db()).insertSpec(spec('REQ-PAY-031', 'requirement'));
  writeWork({ state: 'building', requirement: 'REQ-PAY-031', stage: 'implement', runId: 'run-77' });
  captureTurns(db(), project.dir, hook(transcript([{}])));
  const t = turnEvents()[0]!;
  expect(t.payload).toMatchObject({ requirement: 'REQ-PAY-031', attribution: 'work_state', work_state: 'building', stage: 'implement', run_id: 'run-77', spec_state: 'authored' });
  expect(t.run_id).toBe('run-77');
  expectAllValid();
}

function reqUsage002A2(): void {
  // The fixture's first turn calls specship_spec {spec_id: "REQ-PAY-031"}; no work.json.
  captureTurns(db(), project.dir, hook(FIXTURE));
  const t = turnEvents()[0]!;
  expect(t.payload).toMatchObject({ requirement: 'REQ-PAY-031', attribution: 'inferred', work_state: 'idle', spec_refs: ['REQ-PAY-031'] });
}

function reqUsage002A3(): void {
  const many = Array.from({ length: 60 }, (_, i) => `REQ-BULK-${String(i + 1).padStart(3, '0')}`);
  captureTurns(db(), project.dir, hook(transcript([
    { calls: [{ name: 'mcp_specship_specship_spec', args: { spec_id: 'REQ-PAY-031' } }, { name: 'mcp_specship_specship_spec', args: { spec_id: 'REQ-PAY-032' } }, { name: 'mcp_specship_specship_spec', args: { spec_id: 'REQ-PAY-031' } }] },
    { calls: [{ name: 'mcp_specship_specship_explore', args: { query: many.join(' ') } }] },
  ])));
  const [a, b] = turnEvents();
  expect(a!.payload.requirement).toBeUndefined(); // null is not sent
  expect(a!.payload).toMatchObject({ attribution: 'none', spec_refs: ['REQ-PAY-031', 'REQ-PAY-032'] });
  expect(b!.payload.spec_refs).toEqual(many.slice(0, 50));
}

function reqUsage002A4(): void {
  captureTurns(db(), project.dir, hook(transcript([
    { calls: [{ name: 'write_file', args: { file_path: path.join(project.dir, 'specs', 'payments.md'), content: 'x' } }, { name: 'replace', args: { file_path: 'src/a.ts' } }] },
    { calls: [{ name: 'read_file', args: { file_path: 'specs/payments.md' } }] },
  ])));
  const [a, b] = turnEvents();
  expect(a!.payload.spec_files).toEqual(['specs/payments.md']);
  expect(b!.payload).toMatchObject({ spec_refs: [], spec_files: [], attribution: 'none' });
}

function reqUsage002A5(): void {
  writeWork('{ not json');
  const r = captureTurns(db(), project.dir, hook(transcript([{}])));
  expect(r.turns).toBe(1);
  expect(turnEvents()[0]!.payload).toMatchObject({ work_state: 'idle', attribution: 'none' });
}

function reqUsage002A6(): void {
  captureTurns(db(), project.dir, hook(transcript([{}, {}, {}])));
  expect(turnEvents().map((e) => e.payload.captured_late)).toEqual([true, true, false]);
}

const STATES = ['idle', 'speccing', 'approved', 'building', 'awaiting-final', 'shipped'] as const;
const IDS = ['REQ-X-001', 'REQ-X-002', 'REQ-X-003', 'REQ-X-004', 'REQ-X-005'];

/** REQ-USAGE-002.P1: the three attribution rules, in order. */
function attributionFollowsRules(): void {
  fc.assert(
    fc.property(fc.constantFrom(...STATES), fc.option(fc.constantFrom(...IDS), { nil: undefined }), fc.array(fc.constantFrom(...IDS), { maxLength: 6 }), (state, requirement, refs) => {
      const got = attributeTurn({ state, requirement }, refs);
      const distinct = [...new Set(refs)];
      if (state !== 'idle' && requirement) expect(got).toEqual({ requirement, attribution: 'work_state' });
      else if (distinct.length === 1) expect(got).toEqual({ requirement: distinct[0], attribution: 'inferred' });
      else expect(got).toEqual({ requirement: null, attribution: 'none' });
    }),
  );
}

// ----------------------------------------------------------------- REQ-USAGE-003

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
function seedRun(runId: string, opts: { planModel?: string; implModel?: string; runModel?: boolean } = {}): void {
  const sq = new SpecQueries(db());
  sq.insertWorkflowRun({
    id: runId, workflowName: 'spec-implement', status: 'completed', inputs: { SPEC_ID: 'REQ-PAY-031' },
    startedAt: T0, completedAt: T0 + 400_000, lastActivityAt: T0 + 400_000, createdAt: T0, metadata: { agent: 'gemini' },
  } as never);
  const stats = (model: string | undefined, input: number, output: number) => ({ durationMs: 10_000, ...(model ? { model } : {}), tokens: { input, output } });
  const steps: Array<[string, Record<string, unknown>, number]> = [
    ['step_started', { stepId: 'plan', kind: 'prompt' }, 1_000],
    ['step_completed', { stepId: 'plan', stats: stats(opts.planModel ?? 'gemini-3.8-pro', 1_000, 200) }, 11_000],
    ['step_started', { stepId: 'implement', kind: 'prompt' }, 20_000],
    ['step_failed', { stepId: 'implement', stats: stats(opts.implModel ?? 'gemini-3.8-flash', 5_000, 800) }, 30_000],
    ['step_started', { stepId: 'implement', kind: 'prompt' }, 40_000],
    ['step_completed', { stepId: 'implement', stats: stats(opts.implModel ?? 'gemini-3.8-flash', 5_000, 800) }, 50_000],
  ];
  for (const [type, data, at] of steps) sq.insertWorkflowEvent({ workflowRunId: runId, eventType: type as never, data, createdAt: T0 + at } as never);
}

function reqUsage003A1(): void {
  seedRun('r-1');
  const r = buildRunReport(db(), project.dir, 'r-1');
  expect(r.payload.tokens_by_model).toEqual({
    'gemini-3.8-pro': { input_tokens: 1_000, output_tokens: 200 },
    'gemini-3.8-flash': { input_tokens: 10_000, output_tokens: 1_600 },
  });
  expect(Object.keys(r.payload.cost as object).sort()).toEqual(['implement', 'plan']);
  expect((r.payload.cost as TokenMap).implement).toEqual({ input_tokens: 10_000, output_tokens: 1_600 });
}

const PRICES = {
  'gemini-3.8-pro': { input_per_mtok: 2, output_per_mtok: 10, cached_per_mtok: 0.5, currency: 'USD' },
  'gemini-3.8-flash': { input_per_mtok: 0.3, output_per_mtok: 2.5, cached_per_mtok: 0.075, currency: 'USD' },
};
const WINDOW = { from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-31T00:00:00Z') };
const asDeveloper = (e: TelemetryEnvelope): TelemetryEnvelope => ({ ...e, source: 'developer' });

function reqUsage003A2(): void {
  for (let i = 1; i <= 5; i++) {
    seedRun(`r-${i}`);
    queueRunReport(db(), project.dir, `r-${i}`);
  }
  const quality = envelopes('specship.quality/1').map(asDeveloper);
  expectAllValid();
  const f = computeFigures(quality, { ...WINDOW, prices: PRICES });
  // 1,000 × 2 + 200 × 10 + 10,000 × 0.3 + 1,600 × 2.5, per million
  const perRun = (1_000 * 2 + 200 * 10 + 10_000 * 0.3 + 1_600 * 2.5) / 1e6;
  expect(f.cost.cost_per_run.value).toBeCloseTo(perRun, 12);
  expect(f.cost.unpriced_models).toEqual([]);
  // An older client: no tokens_by_model, cost by stage only.
  const old = quality.map((e) => {
    const p = { ...e.payload };
    delete p.tokens_by_model;
    return { ...e, payload: p };
  });
  expect(computeFigures(old, { ...WINDOW, prices: PRICES }).cost.cost_per_run.value).toBeCloseTo(perRun, 12);
}

function reqUsage003A3(): void {
  writeWork({ state: 'building', requirement: 'REQ-PAY-031', history: [{ from: 'approved', to: 'building', at: new Date(T0).toISOString(), command: 'build' }] });
  seedRun('r-1');
  queueRunReport(db(), project.dir, 'r-1');
  const stages = envelopes('specship.stage/1');
  const impl = stages.filter((e) => e.payload.stage === 'implement').sort((a, b) => Number(a.payload.attempt) - Number(b.payload.attempt));
  expect(impl.map((e) => e.payload.attempt)).toEqual([1, 2]);
  for (const e of impl) {
    expect(e.payload).toMatchObject({ requirement: 'REQ-PAY-031', work_state: 'building', tokens: { 'gemini-3.8-flash': { input_tokens: 5_000, output_tokens: 800 } } });
  }
  expect(impl[0]!.payload.status).toBe('failed');
  expect(impl[1]!.payload.status).toBe('completed');
  expectAllValid();
}

function reqUsage003A4(): void {
  seedRun('r-1', { planModel: '', implModel: '' });
  const r = buildRunReport(db(), project.dir, 'r-1');
  expect(Object.keys(r.payload.tokens_by_model as object)).toEqual(['unknown']);
  queueRunReport(db(), project.dir, 'r-1');
  const f = computeFigures(envelopes('specship.quality/1').map(asDeveloper), { ...WINDOW, prices: PRICES });
  expect(f.cost.unpriced_models).toEqual(['unknown']);
  // A cost key that names no stage is read as a model, as older clients sent it.
  expect(runTokensByModel({ cost: { 'gemini-3.8-pro': { input_tokens: 5 } } })).toEqual({ 'gemini-3.8-pro': { input_tokens: 5, output_tokens: 0, cached_tokens: 0 } });
}

// ----------------------------------------------------------------- REQ-USAGE-004

function git(dir: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: dir, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
}

const PAYMENTS = `---
id: PAY-DOC
title: Payments
---

<!-- id: PAY-DOC -->
# Payments

<!-- id: REQ-PAY-031 -->
## Partial refunds MUST be capped

## Acceptance
<!-- id: REQ-PAY-031.A1 -->
- one
<!-- id: REQ-PAY-031.A2 -->
- two
<!-- id: REQ-PAY-031.A3 -->
- three

<!-- id: REQ-PAY-032 -->
## Refunds MUST be logged

## Acceptance
<!-- id: REQ-PAY-032.A1 -->
- one
<!-- id: REQ-PAY-032.A2 -->
- two
`;

/** A real repository and index: baseline sync, commit by priya, sync. Returns the events after. */
async function authoringRepo(): Promise<{ dir: string; events: () => TelemetryEnvelope[]; sync: () => Promise<void>; close: () => void }> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-repo-')));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'priya@corp.example');
  git(dir, 'config', 'user.name', 'Priya');
  git(dir, 'config', 'commit.gpgsign', 'false');
  fs.mkdirSync(path.join(dir, 'specs', 'later-idea'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs', 'later-idea', 'brief.md'), '---\nslug: later-idea\ncreated: 2026-12-01\n---\n# Cache the snapshots\n\nCache them.\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# repo\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  const cg = await SpecShip.init(dir, { index: true, silent: true } as never);
  await cg.sync(); // baseline
  fs.writeFileSync(path.join(dir, 'specs', 'payments.md'), PAYMENTS);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'payments spec');
  await cg.sync();
  return {
    dir,
    events: () => {
      const conn = DatabaseConnection.open(getDatabasePath(dir));
      try { return allEvents(conn.getDb()).map((r) => r.envelope); } finally { conn.close(); }
    },
    sync: async () => { await cg.sync(); },
    close: () => { cg.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

async function reqUsage004A1(): Promise<void> {
  const repo = await authoringRepo();
  try {
    const spec = repo.events().filter((e) => e.schema === 'specship.spec/1');
    const docs = spec.filter((e) => e.payload.event === 'document_authored');
    expect(docs).toHaveLength(1);
    expect(docs[0]!.payload).toMatchObject({ document: 'PAY-DOC', spec_file: 'specs/payments.md', requirements: 2, criteria: 5, author: 'priya@corp.example' });
    const authored = spec.filter((e) => e.payload.event === 'authored').sort((a, b) => String(a.payload.requirement).localeCompare(String(b.payload.requirement)));
    expect(authored.map((e) => [e.payload.requirement, e.payload.document, e.payload.criteria, e.payload.author])).toEqual([
      ['REQ-PAY-031', 'PAY-DOC', 3, 'priya@corp.example'],
      ['REQ-PAY-032', 'PAY-DOC', 2, 'priya@corp.example'],
    ]);
    expectAllValid(spec);
  } finally {
    repo.close();
  }
}

async function reqUsage004A2(): Promise<void> {
  const repo = await authoringRepo();
  try {
    const before = repo.events().filter((e) => e.schema === 'specship.spec/1').length;
    await repo.sync();
    expect(repo.events().filter((e) => e.schema === 'specship.spec/1')).toHaveLength(before);
  } finally {
    repo.close();
  }
}

async function reqUsage004A3(): Promise<void> {
  const repo = await authoringRepo();
  try {
    fs.appendFileSync(path.join(repo.dir, 'specs', 'payments.md'), '\n<!-- id: REQ-PAY-033 -->\n## Refunds MUST be idempotent\n\n## Acceptance\n<!-- id: REQ-PAY-033.A1 -->\n- one\n');
    await repo.sync();
    const e = repo.events().find((x) => x.schema === 'specship.spec/1' && x.payload.requirement === 'REQ-PAY-033' && x.payload.event === 'authored')!;
    expect(e.payload.author).toBeUndefined(); // null is not sent
    expect(e.payload.criteria).toBe(1);
  } finally {
    repo.close();
  }
}

async function reqUsage004A4(): Promise<void> {
  const repo = await authoringRepo();
  try {
    const inv = repo.events().filter((e) => e.schema === 'specship.inventory/1');
    expect(inv).toHaveLength(1); // one per UTC day: the baseline sync's
    // The baseline saw no spec yet; the counts come from the files at that sync.
    expect(inv[0]!.payload).toMatchObject({ documents: 0, requirements: 0, criteria: 0, ideas: 1 });
    // A fresh day's inventory carries the authored document.
    const conn = DatabaseConnection.open(getDatabasePath(repo.dir));
    try {
      const { captureSpecLifecycle } = await import('../src/telemetry/spec-capture');
      captureSpecLifecycle(conn.getDb(), repo.dir, new SpecQueries(conn.getDb()), new Date(Date.now() + 86_400_000));
    } finally {
      conn.close();
    }
    const next = repo.events().filter((e) => e.schema === 'specship.inventory/1').sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).at(-1)!;
    expect(next.payload).toMatchObject({ documents: 1, requirements: 2, criteria: 5, ideas: 1 });
    expectAllValid([next]);
  } finally {
    repo.close();
  }
}

// ----------------------------------------------------------------- REQ-USAGE-005

function reqUsage005A1(): void {
  captureTurns(db(), project.dir, hook(FIXTURE));
  const turns = turnEvents();
  for (const t of turns) {
    const s = Date.parse(String(t.payload.started_at));
    const e = Date.parse(String(t.payload.ended_at));
    expect(s).toBeLessThanOrEqual(e);
    expect(t.payload.duration_ms).toBe(e - s);
  }
  expect(turns[0]!.payload.wait_before_ms).toBeUndefined(); // the first turn has none
  expect(turns[1]!.payload.wait_before_ms).toBe(Date.parse(String(turns[1]!.payload.started_at)) - Date.parse(String(turns[0]!.payload.ended_at)));
}

function reqUsage005A2(): void {
  captureTurns(db(), project.dir, hook(FIXTURE)); // AfterAgent, then the session ends
  captureSessionEnd(db(), project.dir, hook(FIXTURE, 'SessionEnd'));
  const turns = turnEvents();
  const end = envelopes('specship.session/1').find((e) => e.payload.event === 'session_end')!;
  expect(end.payload.active_ms).toBe(turns.reduce((n, t) => n + Number(t.payload.duration_ms), 0));
  expect(end.payload.turns).toBe(turns.length);
  expect(end.payload.started_at).toMatch(/^2026-12-14T/);
  expect(end.payload.ended_at).toMatch(/Z$/);
}

function cliRun(dir: string, args: string[]): number {
  const childEnv = { ...process.env, NO_COLOR: '1' };
  for (const k of ['GEMINI_CLI', 'SPECSHIP_AGENT_TOOL', 'CLAUDECODE']) delete childEnv[k];
  return spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env: childEnv, encoding: 'utf-8' }).status ?? 1;
}

async function reqUsage005A3(): Promise<void> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-cli-')));
  try {
    git(dir, 'init', '-q');
    expect(cliRun(dir, ['init', '.'])).toBe(0);
    expect(cliRun(dir, ['sync', '--quiet'])).toBe(0);
    const conn = DatabaseConnection.open(getDatabasePath(dir));
    try {
      const cli = allEvents(conn.getDb()).map((r) => r.envelope).filter((e) => e.schema === 'specship.cli/1');
      const sync = cli.filter((e) => e.payload.command === 'sync');
      expect(sync).toHaveLength(1);
      expect(sync[0]!.payload).toMatchObject({ command: 'sync', exit_code: 0, in_agent: false });
      expect(typeof sync[0]!.payload.duration_ms).toBe('number');
      expect(JSON.stringify(sync[0])).not.toContain('--quiet');
      expectAllValid(cli);
    } finally {
      conn.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function reqUsage005A4(): Promise<void> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-cli-')));
  try {
    git(dir, 'init', '-q');
    expect(cliRun(dir, ['init', '.'])).toBe(0);
    cliRun(dir, ['telemetry', 'status']);
    expect(cliRun(dir, ['ready', 'REQ-NOPE-001'])).toBe(1);
    const conn = DatabaseConnection.open(getDatabasePath(dir));
    try {
      const cli = allEvents(conn.getDb()).map((r) => r.envelope).filter((e) => e.schema === 'specship.cli/1');
      expect(cli.some((e) => String(e.payload.command).startsWith('telemetry'))).toBe(false);
      expect(cli.find((e) => e.payload.command === 'ready')!.payload.exit_code).toBe(1);
    } finally {
      conn.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  expect(recordsCommand('telemetry flush')).toBe(false);
  expect(recordsCommand('guard')).toBe(false);
  expect(recordsCommand('workflow run')).toBe(true);
  // An agent's run is marked in_agent; outside a SpecShip project nothing is recorded.
  expect(recordCliCommand('sync', Date.now(), 0, { cwd: os.tmpdir(), env: { GEMINI_CLI: '1' } })).toBe(false);
}

// ----------------------------------------------------------------- REQ-USAGE-006

function reqUsage006A1(): void {
  expect(publishedSchemaIds()).toContain('specship.cli/1');
  const props = (id: string): string[] => Object.keys((payloadJsonSchema(id)!.properties as object) ?? {});
  expect(props('specship.session/1')).toEqual(expect.arrayContaining([
    'requirement', 'attribution', 'work_state', 'stage', 'run_id', 'spec_state', 'spec_refs', 'spec_files', 'captured_late',
    'started_at', 'ended_at', 'wait_before_ms', 'active_ms', 'tokens',
  ]));
  const tok = ((payloadJsonSchema('specship.session/1')!.properties as any).tokens.additionalProperties.properties) as object;
  expect(Object.keys(tok)).toEqual(expect.arrayContaining([...FIELDS]));
  expect(props('specship.stage/1')).toEqual(expect.arrayContaining(['requirement', 'work_state', 'tokens']));
  expect(props('specship.quality/1')).toEqual(expect.arrayContaining(['tokens_by_model', 'cost']));
  expect(props('specship.spec/1')).toEqual(expect.arrayContaining(['document', 'criteria', 'requirements', 'author']));
  expect(props('specship.inventory/1')).toEqual(expect.arrayContaining(['documents', 'criteria', 'ideas']));
  expect(props('specship.cli/1')).toEqual(['command', 'started_at', 'duration_ms', 'exit_code', 'in_agent']);
}

/** The appendix examples of specs/lite-usage-telemetry.md. */
function appendixExamples(): Array<{ schema: string; payload: Record<string, unknown> }> {
  const md = fs.readFileSync(path.join(__dirname, '..', 'specs', 'lite-usage-telemetry.md'), 'utf-8');
  const appendix = md.slice(md.indexOf('**Appendix: example events.**'));
  const out: Array<{ schema: string; payload: Record<string, unknown> }> = [];
  for (const m of appendix.matchAll(/\(`(specship\.[a-z]+\/1)`\):\n\n```json\n([\s\S]*?)```/g)) {
    out.push({ schema: m[1]!, payload: JSON.parse(m[2]!.replace(/"7c1e2f40-…"/, '"7c1e2f40"')) });
  }
  return out;
}

function reqUsage006A2(): void {
  const examples = appendixExamples();
  expect(examples.map((e) => e.schema)).toEqual(['specship.session/1', 'specship.stage/1', 'specship.spec/1', 'specship.cli/1']);
  for (const e of examples) expect(validate(payloadJsonSchema(e.schema)!, e.payload), e.schema).toEqual([]);
}

function reqUsage006A3(): void {
  // A DEVPORTAL-DOC client's turn: three counts, none of the new fields.
  const old = { event: 'turn', turn: 1, duration_ms: 1000, tool_calls: 0, transcript_unreadable: false, tokens: { 'gemini-3.8-flash': { input_tokens: 1, output_tokens: 2, cached_tokens: 3 } } };
  expect(validate(payloadJsonSchema('specship.session/1')!, old)).toEqual([]);
  expect(validate(payloadJsonSchema('specship.quality/1')!, { run_id: 'r', cost: { 'gemini-3.8-flash': { input_tokens: 1 } } })).toEqual([]);
  expect(validate(payloadJsonSchema('specship.inventory/1')!, { date: '2026-12-14', requirements: 1 })).toEqual([]);
}

function reqUsage006A4(): void {
  const s = payloadJsonSchema('specship.session/1')!;
  expect(validate(s, { event: 'turn', attribution: 'guessed' }).length).toBeGreaterThan(0);
  expect(validate(s, { event: 'turn', spec_refs: 'REQ-PAY-031' }).length).toBeGreaterThan(0);
}

const BUILT = fs.existsSync(CLI);

describe('REQ-USAGE-001: every token count, per model', () => {
  it('turn tokens are the six recorded counts summed per model (REQ-USAGE-001.A1)', reqUsage001A1);
  it('session_end tokens are the per-model sum of its turns (REQ-USAGE-001.A2)', reqUsage001A2);
  it('counts the host did not record are absent (REQ-USAGE-001.A3)', reqUsage001A3);
  it('the shared figures fixture prices the same (REQ-USAGE-001.A4)', reqUsage001A4);
  it('sums are per model and per field (REQ-USAGE-001.P1)', sumTokensIsPerModelSum);
});

describe('REQ-USAGE-002: what each turn was spent on', () => {
  it('a building work state names the requirement and stage (REQ-USAGE-002.A1)', reqUsage002A1);
  it('an idle turn naming one requirement is inferred (REQ-USAGE-002.A2)', reqUsage002A2);
  it('several requirements: none, with every ref listed, at most 50 (REQ-USAGE-002.A3)', reqUsage002A3);
  it('spec files written are listed (REQ-USAGE-002.A4)', reqUsage002A4);
  it('an unreadable work.json reads as idle (REQ-USAGE-002.A5)', reqUsage002A5);
  it('turns captured late are marked (REQ-USAGE-002.A6)', reqUsage002A6);
  it('attribution follows the three rules in order (REQ-USAGE-002.P1)', attributionFollowsRules);
});

describe('REQ-USAGE-003: workflow tokens per model, stage and requirement', () => {
  it('tokens_by_model regroups stage tokens; cost stays by stage (REQ-USAGE-003.A1)', reqUsage003A1);
  it('runs are priced from tokens_by_model, and from cost without it (REQ-USAGE-003.A2)', reqUsage003A2);
  it('each stage attempt carries its requirement and tokens (REQ-USAGE-003.A3)', reqUsage003A3);
  it('tokens without a model count under unknown (REQ-USAGE-003.A4)', reqUsage003A4);
});

describe('REQ-USAGE-004: spec authoring', () => {
  it('a new document and its requirements carry counts and author (REQ-USAGE-004.A1)', reqUsage004A1, 60_000);
  it('a repeat sync sends nothing more (REQ-USAGE-004.A2)', reqUsage004A2, 60_000);
  it('an uncommitted requirement has no author (REQ-USAGE-004.A3)', reqUsage004A3, 60_000);
  it('the inventory counts documents, criteria and ideas (REQ-USAGE-004.A4)', reqUsage004A4, 60_000);
});

describe('REQ-USAGE-005: activity timestamps', () => {
  it('turns carry start, end and the wait before (REQ-USAGE-005.A1)', reqUsage005A1);
  it('session_end carries active time and turns (REQ-USAGE-005.A2)', reqUsage005A2);
  it.skipIf(!BUILT)('a terminal command is recorded without arguments (REQ-USAGE-005.A3)', reqUsage005A3, 60_000);
  it.skipIf(!BUILT)('telemetry commands are not recorded; exit codes are (REQ-USAGE-005.A4)', reqUsage005A4, 60_000);
});

describe('REQ-USAGE-006: published for the backend', () => {
  it('the export holds every new field and specship.cli/1 (REQ-USAGE-006.A1)', reqUsage006A1);
  it('the appendix examples validate (REQ-USAGE-006.A2)', reqUsage006A2);
  it('a DEVPORTAL-DOC client event still validates (REQ-USAGE-006.A3)', reqUsage006A3);
  it('a wrong attribution or spec_refs type fails (REQ-USAGE-006.A4)', reqUsage006A4);
});
