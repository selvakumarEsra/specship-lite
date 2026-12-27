/**
 * BASE-DOC REQ-BASE-008..011 — `specship baseline`: run selection, the
 * per-ticket record (pass, fix attempts, tokens, time, model), the aggregates
 * and the Phase 0 exit check, and the documented one-command procedure.
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpecQueries } from '../src/db/spec-queries';
import type { DatabaseConnection } from '../src/db';
import {
  aggregateBaseline,
  buildBaseline,
  buildTicketBaseline,
  renderBaselineMarkdown,
  selectBaselineRuns,
} from '../src/baseline/report';
import { BIN, cliEnv, isolateTelemetryEnv, makeProject, runCli } from './helpers/telemetry-fixtures';

const ROOT = path.resolve(__dirname, '..');
const T0 = 1_766_000_000_000;

let project: ReturnType<typeof makeProject>;
let env: ReturnType<typeof isolateTelemetryEnv>;
beforeEach(() => {
  env = isolateTelemetryEnv();
  project = makeProject('baseline-');
});
afterEach(() => {
  project.cleanup();
  env.restore();
});

interface SeedStage {
  id: string;
  kind?: string;
  status?: 'completed' | 'failed' | 'skipped';
  starts?: number;
  revision?: boolean;
  ms?: number;
  tokens?: { input: number; output: number; cached?: number };
  retries?: number;
}

interface SeedTicket {
  runId: string;
  status?: string;
  verify?: string | null;
  jira?: string;
  specId?: string;
  createdAt?: number;
  stages: SeedStage[];
}

/** Seed a run, its step events and its verify artifact directly in the store. */
function seedTicket(conn: DatabaseConnection, dir: string, t: SeedTicket): void {
  const sq = new SpecQueries(conn.getDb());
  const start = t.createdAt ?? T0;
  let at = start;
  const ev = (eventType: string, data: Record<string, unknown>): void => {
    at += 1000;
    sq.insertWorkflowEvent({ workflowRunId: t.runId, eventType: eventType as never, data, createdAt: at });
  };
  sq.insertWorkflowRun({
    id: t.runId,
    workflowName: 'spec-implement',
    status: (t.status ?? 'completed') as never,
    inputs: { SPEC_ID: t.specId ?? `REQ-X-${t.runId}`, ...(t.jira ? { JIRA_KEY: t.jira } : {}) },
    startedAt: start,
    completedAt: start + 600_000,
    lastActivityAt: start + 600_000,
    createdAt: start,
    metadata: { agent: 'gemini' },
  });
  ev('run_started', { workflowName: 'spec-implement' });
  for (const s of t.stages) {
    if (s.status === 'skipped') {
      ev('step_skipped', { stepId: s.id, reason: 'when_condition_false' });
      continue;
    }
    for (let i = 0; i < (s.starts ?? 1); i++) {
      ev('step_started', { stepId: s.id, kind: s.kind ?? 'prompt', ...(s.revision ? { revision: true } : {}) });
      const last = i === (s.starts ?? 1) - 1;
      const stats = s.tokens || s.ms ? { model: 'gemini-3.8-flash', durationMs: s.ms ?? 1000, ...(s.tokens ? { tokens: { ...s.tokens, total: s.tokens.input + s.tokens.output } } : {}) } : undefined;
      if (!last) ev('step_failed', { stepId: s.id, error: 'x' });
      else if (s.status === 'failed') ev('step_failed', { stepId: s.id, error: 'x', ...(s.retries ? { retries: s.retries } : {}) });
      else ev('step_completed', { stepId: s.id, ...(stats ? { stats } : {}), ...(s.retries ? { retries: s.retries } : {}) });
    }
  }
  if (t.verify !== null) {
    const nodes = path.join(dir, '.specship', 'artifacts', 'runs', t.runId, 'nodes');
    fs.mkdirSync(nodes, { recursive: true });
    fs.writeFileSync(path.join(nodes, 'verify.md'), `tests ran\nVERIFY_RESULT=${t.verify ?? 'ran-and-passed'}\n`);
  }
}

function plainTicket(runId: string, i: number, pass: boolean, createdAt = T0): SeedTicket {
  return {
    runId,
    jira: `PAY-${i}`,
    createdAt,
    verify: pass ? 'ran-and-passed' : 'ran-and-failed',
    stages: [
      { id: 'plan', ms: 10_000, tokens: { input: 100 * i, output: 10 * i } },
      { id: 'implement', ms: 60_000, tokens: { input: 1000 * i, output: 100 * i, cached: 50 * i } },
      { id: 'verify', kind: 'bash', ms: 5_000 },
    ],
  };
}

// --- REQ-BASE-008 -----------------------------------------------------------

async function reqBase008A1(): Promise<void> {
  seedTicket(project.conn, project.dir, plainTicket('aaaa1111-0000-0000-0000-000000000001', 1, true, T0));
  seedTicket(project.conn, project.dir, plainTicket('bbbb2222-0000-0000-0000-000000000002', 2, true, T0 + 1000));
  seedTicket(project.conn, project.dir, plainTicket('cccc3333-0000-0000-0000-000000000003', 3, false, T0 + 86_400_000 * 10));
  const batch = path.join(project.dir, 'batch.json');
  fs.writeFileSync(batch, JSON.stringify({ waves: [['REQ-X']], runs: [{ specId: 'REQ-X', runId: 'aaaa1111-0000-0000-0000-000000000001', status: 'completed', wave: 0 }] }));
  const since = new Date(T0 + 86_400_000 * 5);
  const ids = selectBaselineRuns(project.conn.getDb(), { runIds: ['aaaa1111', 'bbbb2222'], since, batchFile: batch });
  expect(ids).toEqual(['aaaa1111-0000-0000-0000-000000000001', 'bbbb2222-0000-0000-0000-000000000002', 'cccc3333-0000-0000-0000-000000000003']);

  project.conn.close();
  const r = await runCli(['baseline', 'aaaa1111', 'bbbb2222', '--since', since.toISOString(), '--batch', batch, '--path', project.dir, '--json'], cliEnv({}));
  expect(r.status).toBe(0);
  const doc = JSON.parse(r.stdout);
  expect(doc.tickets.map((t: { runId: string }) => t.runId)).toEqual(ids);
}

/** Wait until `pred` holds on the accumulated text, or time out. */
function waitFor(read: () => string, pred: (s: string) => boolean, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = (): void => {
      if (pred(read())) return resolve();
      if (Date.now() - t0 > ms) return reject(new Error(`timed out; saw: ${read()}`));
      setTimeout(tick, 100);
    };
    tick();
  });
}

async function reqBase008A2(): Promise<void> {
  project.conn.close();
  const dir = project.dir;
  fs.mkdirSync(path.join(dir, 'specs'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'specs', 'x.md'),
    '---\nid: X-DOC\n---\n\n<!-- id: REQ-X-001 -->\n## Thing\n\nimplementations:\n  - src/x.ts:x\n',
  );
  fs.mkdirSync(path.join(dir, '.specship', 'workflows'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.specship', 'workflows', 'pause-probe.yaml'),
    [
      'name: pause-probe',
      'description: pauses at a gate, then verifies',
      'inputs:',
      '  - name: SPEC_ID',
      '    required: true',
      'nodes:',
      '  - id: gate',
      '    kind: approval',
      '    message: approve the plan',
      '  - id: verify',
      '    kind: bash',
      '    depends_on: [gate]',
      '    bash: echo VERIFY_RESULT=ran-and-passed',
      '',
    ].join('\n'),
  );
  const childEnv = cliEnv({});
  const child = spawn(process.execPath, [BIN, 'workflow', 'run-batch', 'pause-probe', '--specs', 'REQ-X-001', '--json', '--path', dir], { env: childEnv, cwd: dir });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
  child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
  const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
  await waitFor(() => stderr, (s) => /is paused/.test(s), 30_000);
  const runId = /([0-9a-f-]{36}) is paused/.exec(stderr)![1]!;
  expect(stdout).not.toMatch(/is paused/);
  expect((await runCli(['workflow', 'approve', runId, '--path', dir], childEnv)).status).toBe(0);
  expect((await runCli(['workflow', 'resume', runId, '--path', dir], childEnv)).status).toBe(0);
  expect(await exited).toBe(0);
  const batch = path.join(dir, 'phase0-batch.json');
  fs.writeFileSync(batch, stdout);
  expect(JSON.parse(stdout).runs[0].runId).toBe(runId);
  const r = await runCli(['baseline', '--batch', batch, '--path', dir, '--json'], childEnv);
  expect(r.status).toBe(0);
  expect(JSON.parse(r.stdout).tickets[0]).toMatchObject({ runId, passed: true, verifyResult: 'ran-and-passed' });
}

async function reqBase008A3(): Promise<void> {
  seedTicket(project.conn, project.dir, plainTicket('dddd4444-0000-0000-0000-000000000004', 4, true));
  seedTicket(project.conn, project.dir, { ...plainTicket('eeee5555-0000-0000-0000-000000000005', 5, true), status: 'paused', verify: null });
  const report = buildBaseline(project.conn.getDb(), project.dir, ['dddd4444-0000-0000-0000-000000000004', 'eeee5555-0000-0000-0000-000000000005']);
  expect(report.tickets.map((t) => t.runId)).toEqual(['dddd4444-0000-0000-0000-000000000004']);
  expect(report.unsettled).toEqual([{ runId: 'eeee5555-0000-0000-0000-000000000005', ticket: 'PAY-5', runStatus: 'paused' }]);
  expect(report.aggregate.tickets).toBe(1);
  expect(report.aggregate.tokensPerTicket.n).toBe(1);
  project.conn.close();
  const r = await runCli(['baseline', 'no-such-run', '--path', project.dir], cliEnv({}));
  expect(r.status).not.toBe(0);
  expect(r.stderr).toMatch(/no-such-run/);
}

// --- REQ-BASE-009 -----------------------------------------------------------

function reqBase009A1(): void {
  const db = project.conn.getDb();
  const base = { stages: [{ id: 'verify', kind: 'bash', ms: 1000 }] };
  seedTicket(project.conn, project.dir, { runId: 'r-pass', verify: 'ran-and-passed', ...base });
  seedTicket(project.conn, project.dir, { runId: 'r-skip', verify: 'skipped', ...base });
  seedTicket(project.conn, project.dir, { runId: 'r-fail', status: 'failed', verify: 'ran-and-failed', ...base });
  seedTicket(project.conn, project.dir, { runId: 'r-none', verify: null, ...base });
  const t = (id: string) => buildTicketBaseline(db, project.dir, id);
  expect(t('r-pass')).toMatchObject({ passed: true, verifyResult: 'ran-and-passed' });
  expect(t('r-skip')).toMatchObject({ passed: false, reason: 'completed but VERIFY_RESULT=skipped' });
  expect(t('r-fail')).toMatchObject({ passed: false, reason: 'run failed; VERIFY_RESULT=ran-and-failed' });
  expect(t('r-none')).toMatchObject({ passed: false, verifyResult: null, reason: expect.stringMatching(/no VERIFY_RESULT marker/) });
}

function reqBase009A2(): void {
  seedTicket(project.conn, project.dir, {
    runId: 'r-fix',
    stages: [
      { id: 'plan', tokens: { input: 10, output: 1 } },
      { id: 'approve_plan__revise_1', revision: true, tokens: { input: 5, output: 1 } },
      { id: 'implement', starts: 2, tokens: { input: 100, output: 10 } },
      { id: 'quality_gate', kind: 'bash', retries: 1 },
      { id: 'fix_quality' },
      { id: 'fix_postcheck', status: 'skipped' },
      { id: 'verify', kind: 'bash' },
    ],
  });
  const t = buildTicketBaseline(project.conn.getDb(), project.dir, 'r-fix');
  expect(t.fixAttempts).toEqual({ total: 4, revisions: 1, fixSteps: 1, retries: 2 });
}

function reqBase009A3(): void {
  seedTicket(project.conn, project.dir, plainTicket('r-tok', 2, true));
  seedTicket(project.conn, project.dir, { runId: 'r-none', stages: [{ id: 'verify', kind: 'bash', ms: 1000 }] });
  const db = project.conn.getDb();
  const t = buildTicketBaseline(db, project.dir, 'r-tok');
  expect(t.ticket).toBe('PAY-2');
  expect(t.model).toBe('gemini-3.8-flash');
  expect(t.wallMs).toBe(600_000);
  const implement = t.stages.find((s) => s.id === 'implement')!;
  expect(implement).toMatchObject({ status: 'completed', wallMs: 60_000, attempts: 1, tokens: { input: 2000, output: 200, cached: 100, total: 2200 } });
  expect(t.tokens).toEqual({ input: 2200, output: 220, cached: 100, total: 2420 });
  const none = buildTicketBaseline(db, project.dir, 'r-none');
  expect(none.tokens).toBeNull();
  const md = renderBaselineMarkdown(buildBaseline(db, project.dir, ['r-tok', 'r-none']));
  expect(md).toMatch(/\| REQ-X-r-none \| r-none \| .* \| not recorded \|/);
}

// --- REQ-BASE-010 -----------------------------------------------------------

function seedTen(withoutTokens = false): string[] {
  const ids: string[] = [];
  for (let i = 1; i <= 10; i++) {
    const id = `run-${String(i).padStart(2, '0')}`;
    const t = plainTicket(id, i, i <= 7);
    if (withoutTokens && i === 10) t.stages = t.stages.map((s) => ({ ...s, tokens: undefined }));
    seedTicket(project.conn, project.dir, t);
    ids.push(id);
  }
  return ids;
}

function reqBase010A1(): void {
  const ids = seedTen();
  const r = buildBaseline(project.conn.getDb(), project.dir, ids);
  const a = r.aggregate;
  expect(a.tickets).toBe(10);
  expect(a.passRate).toBe(0.7);
  // Ticket i has 1210·i tokens; nearest rank: median = 5th, p90 = 9th.
  expect(a.tokensPerTicket).toEqual({ n: 10, median: 6050, p90: 10_890 });
  expect(a.tokensPerStage.plan).toEqual({ n: 10, median: 550, p90: 990 });
  expect(a.tokensPerStage.implement).toEqual({ n: 10, median: 5500, p90: 9900 });
  expect(a.wallTime).toEqual({ totalMs: 6_000_000, medianMs: 600_000 });
  expect(a.phase0Exit).toEqual({ met: true, reason: '10 tickets with token counts' });
  expect(renderBaselineMarkdown(r)).toMatch(/^# Phase 0 baseline\n/);
}

function reqBase010A2(): void {
  for (let i = 1; i <= 3; i++) seedTicket(project.conn, project.dir, plainTicket(`few-${i}`, i, true));
  const few = buildBaseline(project.conn.getDb(), project.dir, ['few-1', 'few-2', 'few-3']);
  expect(few.aggregate.phase0Exit).toEqual({ met: false, reason: '3 of 10 tickets' });
  expect(renderBaselineMarkdown(few)).toMatch(/^# Baseline — not the Phase 0 exit \(3 of 10 tickets\)/);

  project.cleanup();
  project = makeProject('baseline-');
  const ids = seedTen(true);
  const r = buildBaseline(project.conn.getDb(), project.dir, ids);
  expect(r.aggregate.phase0Exit).toEqual({ met: false, reason: '1 of 10 tickets have no token counts' });
  expect(r.aggregate.ticketsWithoutTokens).toEqual(['PAY-10']);
  expect(r.aggregate.tokensPerTicket.n).toBe(9);
  expect(aggregateBaseline(r.tickets).phase0Exit.met).toBe(false);
}

async function reqBase010A3(): Promise<void> {
  const ids = seedTen();
  project.conn.close();
  const out = path.join(project.dir, 'out');
  const r = await runCli(['baseline', ...ids, '--path', project.dir, '--out', out], cliEnv({}));
  expect(r.status).toBe(0);
  const md = fs.readFileSync(path.join(out, 'baseline.md'), 'utf-8');
  const doc = JSON.parse(fs.readFileSync(path.join(out, 'baseline.json'), 'utf-8'));
  expect(doc.schema).toBe('specship.baseline/1');
  expect(doc.tickets).toHaveLength(10);
  expect(md).toMatch(/## Aggregate\n\n\| Measure \| Value \|/);
  expect(md).toMatch(/\| Pass rate \| 70% \(7 of 10\) \|/);
  for (let i = 1; i <= 10; i++) expect(md).toMatch(new RegExp(`^\\| PAY-${i} \\| run-${String(i).padStart(2, '0')}`, 'm'));
}

// --- REQ-BASE-011 -----------------------------------------------------------

async function reqBase011A1(): Promise<void> {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf-8');
  const spec = fs.readFileSync(path.join(ROOT, 'specs', 'lite-baseline.md'), 'utf-8');
  const commands = [
    /specship nexus connect --base-url \S+ --user \S+ --token \S+ +\\?\s*--npm \S+ --maven \S+ --pypi \S+ --go \S+/,
    /specship workflow run-batch spec-implement --specs \S+ --agent gemini --json > \S+/,
    /specship baseline --batch \S+ --out \S+/,
    /specship nexus audit --out \S+ --fail-on-gaps/,
  ];
  for (const doc of [readme, spec]) for (const c of commands) expect(doc).toMatch(c);
  // The CLI accepts every flag the procedure uses.
  const help = async (args: string[]): Promise<string> => (await runCli([...args, '--help'], cliEnv({}))).stdout;
  const connect = await help(['nexus', 'connect']);
  for (const f of ['--base-url', '--user', '--token', '--npm', '--maven', '--pypi', '--go']) expect(connect).toContain(f);
  const audit = await help(['nexus', 'audit']);
  for (const f of ['--out', '--fail-on-gaps']) expect(audit).toContain(f);
  const baseline = await help(['baseline']);
  for (const f of ['--batch', '--out', '--since']) expect(baseline).toContain(f);
  const workflow = await help(['workflow']);
  for (const f of ['--specs', '--agent', '--json']) expect(workflow).toContain(f);
}

async function reqBase011A2(): Promise<void> {
  project.conn.close();
  const r = await runCli(['baseline', '--path', project.dir], cliEnv({}));
  expect(r.status).not.toBe(0);
  expect(r.stderr).toMatch(/run ids, --since <date> or --batch <file>/);
  expect(fs.existsSync(path.join(project.dir, '.specship', 'reports', 'baseline.json'))).toBe(false);
}

describe('BASE-DOC — specship baseline', () => {
  it('REQ-BASE-008.A1: run ids, --since and a batch file combine, each run once', reqBase008A1, 30_000);
  it('REQ-BASE-008.A2: run-batch --json output is a readable batch; pause notices go to stderr', reqBase008A2, 90_000);
  it('REQ-BASE-008.A3: an unknown run id fails naming it; a paused run is unsettled and uncounted', reqBase008A3, 30_000);
  it('REQ-BASE-009.A1: pass needs a completed run and VERIFY_RESULT=ran-and-passed', reqBase009A1);
  it('REQ-BASE-009.A2: fix attempts split into revisions, fix steps and retries', reqBase009A2);
  it('REQ-BASE-009.A3: stages carry wall time, attempts and tokens; a run with no tokens shows not recorded', reqBase009A3);
  it('REQ-BASE-010.A1: pass rate and nearest-rank token percentiles per ticket and per stage', reqBase010A1);
  it('REQ-BASE-010.A2: fewer than ten tickets, or a ticket without tokens, is not the Phase 0 exit', reqBase010A2);
  it('REQ-BASE-010.A3: --out writes baseline.json and baseline.md with a row per ticket', reqBase010A3, 30_000);
  it('REQ-BASE-011.A1: the README and spec carry the four-command procedure and the CLI accepts its flags', reqBase011A1, 60_000);
  it('REQ-BASE-011.A2: baseline with no selection refuses and writes no report', reqBase011A2, 30_000);
});
