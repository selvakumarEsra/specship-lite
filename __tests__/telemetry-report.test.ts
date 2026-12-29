/**
 * TELEM-DOC — the run quality report (REQ-TELEM-006): rebuilt from the run
 * and event records plus the run's test report; one event per run; metadata
 * only; queued automatically when a run settles.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import SpecShip from '../src';
import { WorkflowExecutor } from '../src/workflows/executor';
import { WorktreeProvider } from '../src/isolation/worktree';
import type { WorkflowDefinition } from '../src/workflows/schemas/workflow';
import { buildRunReport, queueRunReport, reportEventId, RunReportError } from '../src/telemetry/report';
import { allEvents } from '../src/telemetry/outbox';
import { saveTelemetryConfig } from '../src/telemetry/config';
import { SpecShipPackageVersion } from '../src/mcp/version';
import { isolateTelemetryEnv, makeProject, seedRun, writeVitestReport } from './helpers/telemetry-fixtures';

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

const SECRET = 'TOP-SECRET-PROMPT-TEXT';

function seedSpec(): void {
  const db = project.conn.getDb();
  const ins = db.prepare(
    `INSERT INTO specs (id, kind, title, body, format, source_path, parent_id, content_hash, created_at, updated_at)
     VALUES (?, ?, ?, '', 'markdown', 'specs/pay.md', ?, 'h', 1, 1)`,
  );
  ins.run('PAY-DOC', 'document', 'Payments', null);
  ins.run('REQ-PAY-014', 'requirement', 'Refunds conserve value', 'PAY-DOC');
  for (const n of [1, 2, 3, 4]) ins.run(`REQ-PAY-014.A${n}`, 'acceptance', `criterion ${n}`, 'REQ-PAY-014');
}

function reqTelem006A1(): void {
  seedSpec();
  const report = writeVitestReport(project.dir, ['passed', 'passed', 'failed', 'skipped']);
  seedRun(project.conn, project.dir, { runId: '16b76728-aaaa-bbbb-cccc-000000000001', reportPath: report });
  const { payload, runId } = buildRunReport(project.conn.getDb(), project.dir, '16b76728');
  expect(runId).toBe('16b76728-aaaa-bbbb-cccc-000000000001');
  expect(payload).toMatchObject({
    run_id: runId,
    repo: path.basename(project.dir),
    requirement: 'REQ-PAY-014',
    jira: 'PAY-1423',
    workflow: 'spec-implement',
    run_status: 'completed',
    agent: 'gemini',
    model: 'gemini-3.8-flash',
    specship_version: SpecShipPackageVersion,
    duration_ms: 60_000,
    spec: { criteria: 4 },
    approvals: { total: 2, human: 1, auto: 1, rejections: 1 },
    tests: { example: { total: 4, passed: 2, failed: 1, skipped: 1, format: 'vitest-json' } },
  });
  const stages = payload.stages as Array<Record<string, unknown>>;
  expect(stages.map((s) => s.id)).toEqual(['implement', 'verify', 'final', 'spec_gate']);
  expect(stages[0]).toEqual({ id: 'implement', kind: 'prompt', status: 'completed', duration_ms: 20_000, attempts: 2, model: 'gemini-3.8-flash' });
  expect(stages[1]).toMatchObject({ id: 'verify', kind: 'bash', status: 'completed', duration_ms: 10_000, attempts: 1 });
  // The queued event passes the allowlist intact: nothing the builder made is dropped.
  const queued = queueRunReport(project.conn.getDb(), project.dir, runId);
  expect(queued.dropped).toEqual([]);
  expect(queued.envelope.schema).toBe('specship.quality/1');
}

function reqTelem006A2(): void {
  seedRun(project.conn, project.dir, { runId: 'run-twice' });
  const db = project.conn.getDb();
  const a = queueRunReport(db, project.dir, 'run-twice');
  const b = queueRunReport(db, project.dir, 'run-twice');
  expect(a.envelope.event_id).toBe(reportEventId('run-twice'));
  expect(b.envelope.event_id).toBe(a.envelope.event_id);
  expect(b.outcome).toBe('replaced');
  // one quality report per run; its stage events (REQ-DEVPORTAL-008) are replaced in place too
  const quality = () => allEvents(db).filter((e) => e.envelope.schema === 'specship.quality/1');
  expect(quality()).toHaveLength(1);
  const total = allEvents(db).length;
  expect(() => queueRunReport(db, project.dir, 'no-such-run')).toThrow(RunReportError);
  expect(quality()).toHaveLength(1);
  expect(allEvents(db)).toHaveLength(total);
}

function reqTelem006A3(): void {
  const report = writeVitestReport(project.dir, ['passed']);
  seedRun(project.conn, project.dir, { runId: 'run-secret', reportPath: report, secret: SECRET });
  const r = queueRunReport(project.conn.getDb(), project.dir, 'run-secret');
  const text = JSON.stringify(r.envelope);
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain('free text');
  // The requirement and Jira key are the only inputs carried.
  expect(r.envelope.payload).toMatchObject({ requirement: 'REQ-PAY-014', jira: 'PAY-1423' });
  expect(text).not.toMatch(/"NOTE"|"comment"|"error"|"output"|"message"/);
}

async function reqTelem006A4(): Promise<void> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'telem-exec-')));
  const cg = await SpecShip.init(dir);
  try {
    const sq = cg.getSpecQueries();
    const executor = new WorkflowExecutor(sq, new WorktreeProvider(sq), dir);
    const reportPath = writeVitestReport(dir, ['passed', 'passed']);
    const WF: WorkflowDefinition = {
      name: 'telemetry-probe',
      nodes: [{ id: 'verify', kind: 'bash', bash: `echo VERIFY_RESULT=ran-and-passed; echo "VERIFY_REPORT=${reportPath} (ingest after merge: x)"` }],
    };
    const FAILING: WorkflowDefinition = { name: 'telemetry-fail', nodes: [{ id: 'boom', kind: 'bash', bash: 'exit 3' }] };
    const db = sq.getDatabase();

    // Unconfigured: runs settle, nothing queued.
    const quiet = await executor.start(WF, { projectRoot: dir });
    expect(sq.getWorkflowRunById(quiet.run.id)!.status).toBe('completed');
    expect(allEvents(db)).toHaveLength(0);

    // Configured: a completed run and a failed run each queue one report.
    saveTelemetryConfig({ endpoint: 'https://metrics.corp.example', token: 't', team: 'payments' });
    const ok = await executor.start(WF, { projectRoot: dir });
    const failed = await executor.start(FAILING, { projectRoot: dir });
    expect(sq.getWorkflowRunById(ok.run.id)!.status).toBe('completed');
    expect(sq.getWorkflowRunById(failed.run.id)!.status).toBe('failed');
    const events = allEvents(db).filter((e) => e.envelope.schema === 'specship.quality/1');
    expect(events.map((e) => e.eventId).sort()).toEqual([reportEventId(ok.run.id), reportEventId(failed.run.id)].sort());
    const okReport = events.find((e) => e.runId === ok.run.id)!.envelope.payload;
    expect(okReport).toMatchObject({ run_status: 'completed', tests: { example: { total: 2, passed: 2 } } });
    expect(events.find((e) => e.runId === failed.run.id)!.envelope.payload).toMatchObject({ run_status: 'failed' });

    // A broken telemetry config never breaks a run.
    fs.writeFileSync(env.configPath, '{not json');
    const still = await executor.start(WF, { projectRoot: dir });
    expect(sq.getWorkflowRunById(still.run.id)!.status).toBe('completed');
  } finally {
    cg.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('run quality report (REQ-TELEM-006)', () => {
  it('REQ-TELEM-006.A1: the report carries identity, spec, stages, approvals and test totals', reqTelem006A1);
  it('REQ-TELEM-006.A2: one event per run; an unknown run is an error', reqTelem006A2);
  it('REQ-TELEM-006.A3: step output, errors, comments and free inputs never appear', reqTelem006A3);
  it('REQ-TELEM-006.A4: a settled run queues its report when telemetry is configured', reqTelem006A4, 30_000);
});
