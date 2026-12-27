/**
 * GATE-DOC REQ-GATE-001 — the `gate` node: run a check, prompt a fix on
 * failure, re-run up to a limit. The check is a real shell command; the fix
 * prompt goes to a stub prompt runner (no model is called).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import SpecShip from '../src';
import { WorkflowExecutor } from '../src/workflows/executor';
import { WorktreeProvider } from '../src/isolation/worktree';
import { GateRunner } from '../src/workflows/runners/gate';
import { validateWorkflow, type DagNode, type WorkflowDefinition } from '../src/workflows/schemas/workflow';
import type { NodeRunner, NodeRunResult, RunnerContext } from '../src/workflows/runners/types';

let dir: string;
let cg: SpecShip;
let executor: WorkflowExecutor;
let prompts: Array<{ id: string; prompt: string }>;
/** What the stub "agent" does when it gets a fix prompt. */
let onFix: (cwd: string, prompt: string) => void;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-gate-'));
  cg = await SpecShip.init(dir);
  const sq = cg.getSpecQueries();
  executor = new WorkflowExecutor(sq, new WorktreeProvider(sq), dir);
  prompts = [];
  onFix = () => undefined;
  const promptStub: NodeRunner = {
    kind: 'prompt',
    run: async (node: DagNode, ctx: RunnerContext): Promise<NodeRunResult> => {
      const prompt = (node as { prompt?: string }).prompt ?? '';
      prompts.push({ id: node.id, prompt });
      onFix(ctx.cwd, prompt);
      return { status: 'completed', output: { text: `fixed by ${node.id}` } };
    },
  };
  const runners = (executor as unknown as { runners: Map<string, NodeRunner> }).runners;
  runners.set('prompt', promptStub);
  runners.set('gate', new GateRunner({ prompt: promptStub }));
});
afterEach(() => {
  cg.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function statusOf(r: StartResult): string {
  return String(cg.getSpecQueries().getWorkflowRunById(r.run.id)?.status);
}

type StartResult = Awaited<ReturnType<WorkflowExecutor['start']>>;
function nodeOutput(r: StartResult, nodeId: string): { status: string; text: string } {
  return { status: String(r.nodeStates.get(nodeId)), text: String(r.outputs.get(nodeId)?.text ?? '') };
}

function reqGate001A1(): void {
  const ok = validateWorkflow({ name: 'g', nodes: [{ id: 'check', kind: 'gate', run: 'true', fix: 'fix it', max_attempts: 3 }] });
  expect(ok.ok, JSON.stringify(ok.errors)).toBe(true);
  const errs = (n: Record<string, unknown>): string[] => validateWorkflow({ name: 'g', nodes: [{ id: 'check', kind: 'gate', ...n }] }).errors.map((e) => e.path);
  expect(errs({})).toContain('nodes[0].run');
  expect(errs({ run: 'true', max_attempts: 6 })).toContain('nodes[0].max_attempts');
  expect(errs({ run: 'true', max_attempts: -1 })).toContain('nodes[0].max_attempts');
  expect(errs({ run: 'true', fix: 42 })).toContain('nodes[0].fix');
}

async function reqGate001A2(): Promise<void> {
  const wf: WorkflowDefinition = { name: 'g-pass', nodes: [{ id: 'check', kind: 'gate', run: 'echo all good', fix: 'fix: $GATE_OUTPUT' }] };
  const r = await executor.start(wf, { projectRoot: dir });
  expect(statusOf(r)).toBe('completed');
  expect(prompts).toEqual([]);
  const out = nodeOutput(r, 'check');
  expect(out.text).toContain('all good');
  expect(out.text.trimEnd().endsWith('GATE_RESULT=pass attempts=1')).toBe(true);
}

async function reqGate001A3(): Promise<void> {
  const check = 'if [ -f fixed ]; then echo ok; else echo "LINT-ERR src/a.ts:3 no-any"; exit 1; fi';
  onFix = (cwd, prompt) => {
    if (prompt.includes('LINT-ERR')) fs.writeFileSync(path.join(cwd, 'fixed'), '1');
  };
  const wf: WorkflowDefinition = { name: 'g-fix', nodes: [{ id: 'check', kind: 'gate', run: check, fix: 'Fix these findings:\n$GATE_OUTPUT', max_attempts: 2 }] };
  const first = await executor.start(wf, { projectRoot: dir });
  expect(statusOf(first)).toBe('completed');
  expect(prompts.length).toBe(1);
  expect(prompts[0].id).toBe('check__fix1');
  expect(prompts[0].prompt).toContain('LINT-ERR src/a.ts:3 no-any');
  expect(prompts[0].prompt).not.toContain('$GATE_OUTPUT');
  expect(nodeOutput(first, 'check').text).toMatch(/GATE_RESULT=pass attempts=2/);

  // A fix that never works: two fix rounds, three runs, then the node fails.
  fs.rmSync(path.join(dir, 'fixed'));
  prompts = [];
  onFix = () => undefined;
  const wf2: WorkflowDefinition = { name: 'g-fail', nodes: [{ id: 'check', kind: 'gate', run: check, fix: 'Fix: $GATE_OUTPUT', max_attempts: 2 }] };
  const second = await executor.start(wf2, { projectRoot: dir });
  expect(statusOf(second)).toBe('failed');
  expect(prompts.map((p) => p.id)).toEqual(['check__fix1', 'check__fix2']);
  const failed = nodeOutput(second, 'check');
  expect(failed.status).toBe('failed');
  expect(failed.text).toMatch(/LINT-ERR|GATE_RESULT=fail/);
}

async function reqGate001A4(): Promise<void> {
  const wf: WorkflowDefinition = {
    name: 'g-refs',
    inputs: [{ name: 'SPEC_ID', required: true }],
    nodes: [
      { id: 'prep', kind: 'bash', bash: "echo \"prepared'; touch pwned; '\"" },
      { id: 'check', kind: 'gate', run: 'echo "checking $INPUT.SPEC_ID with" $prep.output; exit 1', fix: 'Fix $INPUT.SPEC_ID after $prep.output: $GATE_OUTPUT', max_attempts: 1, depends_on: ['prep'] },
    ],
  };
  const r = await executor.start(wf, { projectRoot: dir, inputs: { SPEC_ID: 'REQ-X-001' } });
  expect(statusOf(r)).toBe('failed');
  // The node output is shell-quoted in `run`: its quote and `touch` stay text.
  expect(fs.existsSync(path.join(dir, 'pwned'))).toBe(false);
  expect(nodeOutput(r, 'check').text).toContain("checking REQ-X-001 with prepared'; touch pwned; '");
  expect(prompts.length).toBe(1);
  expect(prompts[0].prompt).toContain("Fix REQ-X-001 after prepared'; touch pwned; '");
  expect(prompts[0].prompt).toContain('checking REQ-X-001');
}

describe('REQ-GATE-001 — the gate node', () => {
  it('REQ-GATE-001.A1: a gate validates; missing run, bad max_attempts or non-string fix are errors', reqGate001A1);
  it('REQ-GATE-001.A2: a passing check completes with no fix prompt and GATE_RESULT=pass attempts=1', reqGate001A2);
  it('REQ-GATE-001.A3: a failing check is fixed with its output and re-run; exhausted fixes fail the node', reqGate001A3);
  it('REQ-GATE-001.A4: inputs and node outputs are substituted in run (escaped) and fix', reqGate001A4);
});
