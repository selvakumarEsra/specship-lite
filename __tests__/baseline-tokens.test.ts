/**
 * BASE-DOC REQ-BASE-006 / REQ-BASE-007 — Gemini token counts are read from
 * the stream-json `result` stats and recorded on each prompt step's
 * completion event and in the run quality report's cost block.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import SpecShip from '../src';
import { WorkflowExecutor } from '../src/workflows/executor';
import { WorktreeProvider } from '../src/isolation/worktree';
import type { WorkflowDefinition } from '../src/workflows/schemas/workflow';
import { handleGeminiStreamLine, readGeminiTokenStats } from '../src/workflows/agents/gemini';
import { newStreamState } from '../src/workflows/agents/types';
import { buildRunReport, queueRunReport } from '../src/telemetry/report';
import { saveTelemetryConfig } from '../src/telemetry/config';
import { isolateTelemetryEnv } from './helpers/telemetry-fixtures';

const FIXTURE = path.resolve(__dirname, 'fixtures', 'gemini-eval', 'without-specship.jsonl');

let dir: string;
let env: ReturnType<typeof isolateTelemetryEnv>;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'base-tokens-')));
  env = isolateTelemetryEnv();
});
afterEach(() => {
  env.restore();
  fs.rmSync(dir, { recursive: true, force: true });
});

function parse(lines: string[]): ReturnType<typeof newStreamState> {
  const state = newStreamState();
  for (const l of lines) handleGeminiStreamLine(l, () => undefined, state);
  return state;
}

function reqBase006A1(): void {
  const result = fs.readFileSync(FIXTURE, 'utf-8').split('\n').find((l) => l.includes('"type":"result"'))!;
  const state = parse([result]);
  expect(state.tokens).toEqual({ input: 52100, output: 1400, total: 53500, cached: 9000 });
  expect(state.durationMs).toBe(128500);
}

function reqBase006A2(): void {
  const stream = readGeminiTokenStats({
    input_tokens: 300,
    output_tokens: 30,
    total_tokens: 330,
    models: { 'gemini-3.8-flash': { input_tokens: 200, output_tokens: 20, total_tokens: 220, cached: 50 }, 'gemini-3.8-flash-lite': { input_tokens: 100, output_tokens: 10 } },
  });
  expect(stream).toEqual({
    input: 300,
    output: 30,
    total: 330,
    byModel: {
      'gemini-3.8-flash': { input: 200, output: 20, total: 220, cached: 50 },
      'gemini-3.8-flash-lite': { input: 100, output: 10, total: 110 },
    },
  });
  // The --output-format json SessionMetrics shape (the repo's aggregate fixture).
  const aggregate = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'fixtures', 'gemini-eval', 'aggregate-json.json'), 'utf-8'));
  expect(readGeminiTokenStats(aggregate.stats)).toEqual({
    input: 18400,
    output: 1000,
    total: 19400,
    cached: 4000,
    byModel: { 'gemini-3.5-flash': { input: 18400, output: 1000, total: 19400, cached: 4000 } },
  });
}

function reqBase006A3(): void {
  expect(readGeminiTokenStats(null)).toBeUndefined();
  expect(readGeminiTokenStats('stats')).toBeUndefined();
  expect(readGeminiTokenStats({ input_tokens: '12', output_tokens: -5, total_tokens: Number.NaN })).toBeUndefined();
  expect(readGeminiTokenStats({ input_tokens: 12, output_tokens: -5 })).toEqual({ input: 12 });
  for (const stats of [null, 'x', { input_tokens: '12' }, { models: 'nope' }]) {
    const state = parse([JSON.stringify({ type: 'result', status: 'success', stats })]);
    expect(state.tokens).toBeUndefined();
    expect(state.failure).toBeUndefined();
  }
}

/** A fake `gemini` that prints a stream with token stats. */
function fakeGemini(stats: Record<string, unknown>): string {
  const bin = path.join(dir, 'gemini');
  const lines = [
    { type: 'init', session_id: 's1', model: 'gemini-3.8-flash' },
    { type: 'message', role: 'assistant', content: 'done' },
    { type: 'result', status: 'success', stats },
  ];
  fs.writeFileSync(
    bin,
    `#!${process.execPath}\nprocess.stdin.on('data',()=>{});process.stdin.on('end',()=>{for(const l of ${JSON.stringify(lines)})process.stdout.write(JSON.stringify(l)+'\\n');});\n`,
  );
  fs.chmodSync(bin, 0o755);
  return bin;
}

async function withGemini<T>(bin: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.SPECSHIP_GEMINI_BIN;
  process.env.SPECSHIP_GEMINI_BIN = bin;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.SPECSHIP_GEMINI_BIN;
    else process.env.SPECSHIP_GEMINI_BIN = prev;
  }
}

const PROMPT_WF: WorkflowDefinition = {
  name: 'tokens-probe',
  nodes: [{ id: 'implement', kind: 'prompt', prompt: 'Say done.' }],
};

async function runPromptWorkflow(): Promise<{ runId: string; cg: SpecShip }> {
  const cg = await SpecShip.init(dir);
  const sq = cg.getSpecQueries();
  const executor = new WorkflowExecutor(sq, new WorktreeProvider(sq), dir);
  const bin = fakeGemini({ input_tokens: 1200, output_tokens: 80, total_tokens: 1280, cached: 400, input: 800, duration_ms: 900 });
  const res = await withGemini(bin, () => executor.start(PROMPT_WF, { projectRoot: dir, agent: 'gemini' }));
  expect(sq.getWorkflowRunById(res.run.id)!.status).toBe('completed');
  return { runId: res.run.id, cg };
}

async function reqBase007A1(): Promise<void> {
  const { runId, cg } = await runPromptWorkflow();
  try {
    const events = cg.getSpecQueries().getDatabase()
      .prepare("SELECT data FROM workflow_events WHERE workflow_run_id = ? AND event_type = 'step_completed'")
      .all(runId) as Array<{ data: string }>;
    const data = JSON.parse(events[0]!.data);
    expect(data.stepId).toBe('implement');
    expect(data.stats).toMatchObject({
      model: 'gemini-3.8-flash',
      durationMs: 900,
      tokens: { input: 1200, output: 80, total: 1280, cached: 400 },
    });
  } finally {
    cg.close();
  }
}

async function reqBase007A2(): Promise<void> {
  const { runId, cg } = await runPromptWorkflow();
  try {
    const db = cg.getSpecQueries().getDatabase();
    const { payload } = buildRunReport(db, dir, runId);
    expect(payload.cost).toEqual({ implement: { input_tokens: 1200, output_tokens: 80, cached_tokens: 400 } });
    saveTelemetryConfig({ endpoint: 'https://metrics.corp.example', token: 't', team: 'payments' });
    const queued = queueRunReport(db, dir, runId);
    expect(queued.dropped).toEqual([]);
    expect(queued.envelope.payload.cost).toEqual(payload.cost);
  } finally {
    cg.close();
  }
}

async function reqBase007A3(): Promise<void> {
  const cg = await SpecShip.init(dir);
  try {
    const sq = cg.getSpecQueries();
    const executor = new WorkflowExecutor(sq, new WorktreeProvider(sq), dir);
    const counter = path.join(dir, 'count');
    const WF: WorkflowDefinition = {
      name: 'retry-probe',
      nodes: [
        {
          id: 'flaky',
          kind: 'bash',
          bash: `if [ -f "${counter}" ]; then echo ok; else touch "${counter}"; echo boom >&2; exit 1; fi`,
          retry: { max_attempts: 2, delay_ms: 1, on_error: 'all' },
        },
      ],
    };
    const res = await executor.start(WF, { projectRoot: dir });
    expect(sq.getWorkflowRunById(res.run.id)!.status).toBe('completed');
    const rows = sq.getDatabase()
      .prepare("SELECT data FROM workflow_events WHERE workflow_run_id = ? AND event_type = 'step_completed'")
      .all(res.run.id) as Array<{ data: string }>;
    expect(JSON.parse(rows[0]!.data)).toMatchObject({ stepId: 'flaky', retries: 1 });
  } finally {
    cg.close();
  }
}

describe('BASE-DOC — Gemini token capture', () => {
  it('REQ-BASE-006.A1: the repo fixture\'s result stats give input, output, total and cached tokens', reqBase006A1);
  it('REQ-BASE-006.A2: a per-model breakdown is read in the stream and the SessionMetrics shape', reqBase006A2);
  it('REQ-BASE-006.A3: malformed stats give no token record and never fail the step', reqBase006A3);
  it('REQ-BASE-007.A1: a prompt step\'s step_completed event carries its tokens', reqBase007A1, 30_000);
  it('REQ-BASE-007.A2: the run report\'s cost block holds each stage\'s tokens and the allowlist keeps them', reqBase007A2, 30_000);
  it('REQ-BASE-007.A3: an automatic retry is counted on the step\'s settle event', reqBase007A3, 30_000);
});
