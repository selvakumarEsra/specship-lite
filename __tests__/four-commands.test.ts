/**
 * GATE-DOC REQ-GATE-003..008 — the four commands' CLI side: start, approvals,
 * build, ship, the work status and the Gemini TOML pack. Jira, Bitbucket and
 * git are fakes or local stubs; no real system is called.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import SpecShip from '../src';
import { runStart } from '../src/lifecycle/start';
import { recordApproval } from '../src/lifecycle/approve';
import { runBuild, BUILD_WORKFLOW } from '../src/lifecycle/build';
import { runShip } from '../src/lifecycle/ship';
import { buildWorkStatus, formatWorkStatus, recordReport } from '../src/lifecycle/work';
import { emptyWorkState, readWorkState, writeWorkState, type WorkState } from '../src/guard/work-state';
import { validateWorkflow, type GateNode, type PromptNode } from '../src/workflows/schemas/workflow';
import { GOVERNANCE_TIER_COMMANDS } from '../src/installer/targets/pack';
import { geminiCommandSet } from '../src/installer/targets/gemini-commands';
import { BIN } from './helpers/telemetry-fixtures';

const ROOT = path.join(__dirname, '..');
let root: string;

const SPEC = `---
id: PAY-DOC
title: Payments
jira_issue: PROJ-7
---

<!-- id: PAY-DOC -->
# Payments

<!-- id: REQ-PAY-001 -->
## The fee MUST be one more than the amount

properties: none — a fixture

implementations:
  - src/fee.ts:fee

verifies:
  - __tests__/fee.test.ts:chargesFee

## Acceptance
<!-- id: REQ-PAY-001.A1 -->
- fee(4) is 5.
`;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'four-cmd-'));
  fs.mkdirSync(path.join(root, '.specship'));
  fs.mkdirSync(path.join(root, 'specs'));
  fs.writeFileSync(path.join(root, 'specs', 'pay.md'), SPEC);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function setState(state: WorkState['state'], extra: Partial<WorkState> = {}): void {
  writeWorkState(root, { ...emptyWorkState(), state, ...extra });
}

const jiraOk = () => ({
  getIssue: async (key: string) => ({ issue: { key, summary: 'Charge a fee', issueType: 'Story', description: '- fee is amount + 1' } }),
});

// --- REQ-GATE-003 start ----------------------------------------------------------

async function reqGate003A1(): Promise<void> {
  const r = await runStart({ projectRoot: root, arg: 'PROJ-7', jira: jiraOk });
  expect(r.ok).toBe(true);
  const s = readWorkState(root);
  expect(s.state).toBe('speccing');
  expect(s.ticket).toMatchObject({ key: 'PROJ-7', summary: 'Charge a fee', type: 'Story', fetched: true });
  const text = r.lines.join('\n');
  expect(text).toContain('spec-author');
  expect(text).toContain('specship ready');
  expect(text).toContain('specship approve');
}

async function reqGate003A2(): Promise<void> {
  const free = await runStart({ projectRoot: root, arg: 'add a late fee', jira: jiraOk });
  expect(free.state.ticket).toMatchObject({ text: 'add a late fee', fetched: false });
  expect(free.lines.join('\n')).toMatch(/no Jira issue was fetched/);
  const down = await runStart({
    projectRoot: root,
    arg: 'PROJ-8',
    jira: () => ({ getIssue: async () => { throw new Error('auth: Jira rejected the token'); } }),
  });
  expect(down.state.state).toBe('speccing');
  expect(down.state.ticket).toMatchObject({ key: 'PROJ-8', fetched: false });
  expect(down.lines.join('\n')).toContain('auth: Jira rejected the token');
  const none = await runStart({ projectRoot: root, arg: 'PROJ-9', jira: () => null });
  expect(none.lines.join('\n')).toMatch(/not configured/);
}

async function reqGate003A3(): Promise<void> {
  for (const st of ['building', 'awaiting-final'] as const) {
    setState(st, { requirement: 'REQ-PAY-001' });
    const r = await runStart({ projectRoot: root, arg: 'PROJ-7', jira: jiraOk });
    expect(r.ok).toBe(false);
    expect(r.lines.join('\n')).toContain('REQ-PAY-001');
    expect(readWorkState(root).state).toBe(st);
  }
  setState('shipped', { requirement: 'REQ-PAY-001' });
  expect((await runStart({ projectRoot: root, arg: 'PROJ-10', jira: jiraOk })).state.state).toBe('speccing');
}

// --- REQ-GATE-004 approvals ----------------------------------------------------------

function reqGate004A1(): void {
  setState('speccing', { requirement: 'REQ-PAY-001' });
  const notReady = recordApproval({ projectRoot: root, env: {}, readiness: () => ({ ready: false, findings: ['criterion A1 has no test'] }) });
  expect(notReady.ok).toBe(false);
  expect(notReady.lines.join('\n')).toContain('criterion A1 has no test');
  expect(readWorkState(root).state).toBe('speccing');
  const ok = recordApproval({ projectRoot: root, env: {}, readiness: () => ({ ready: true, findings: [] }) });
  expect(ok.ok).toBe(true);
  const s = readWorkState(root);
  expect(s.state).toBe('approved');
  expect(s.approvals).toHaveLength(1);
  expect(s.approvals[0].stage).toBe(1);
  expect(s.approvals[0].by).toBeTruthy();
  expect(Date.parse(s.approvals[0].at)).not.toBeNaN();
}

function reqGate004A2(): void {
  setState('awaiting-final', { requirement: 'REQ-PAY-001', runId: 'run-1' });
  const r = recordApproval({ projectRoot: root, env: {}, readiness: () => ({ ready: true, findings: [] }) });
  expect(r.ok && r.stage).toBe(2);
  if (r.ok && r.stage === 2) expect(r.runId).toBe('run-1');
  expect(readWorkState(root).approvals.map((a) => a.stage)).toEqual([2]);
  for (const st of ['idle', 'approved', 'building', 'shipped'] as const) {
    setState(st);
    const refused = recordApproval({ projectRoot: root, env: {}, readiness: () => ({ ready: true, findings: [] }) });
    expect(refused.ok).toBe(false);
    expect(refused.lines.join('\n')).toContain(`"${st}"`);
  }
}

function runCli(args: string[], env: Record<string, string> = {}): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], { env: { ...process.env, ...env }, timeout: 60_000 }, (err, stdout, stderr) => {
      resolve({ status: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

async function reqGate004A3(): Promise<void> {
  setState('awaiting-final', { requirement: 'REQ-PAY-001', runId: 'r1' });
  const before = fs.readFileSync(path.join(root, '.specship', 'session', 'work.json'), 'utf-8');
  for (const args of [['approve'], ['reject', '--reason', 'no'], ['bypass', '--reason', 'x']]) {
    const r = await runCli([...args, '--path', root], { GEMINI_CLI: '1' });
    expect(r.status, args[0]).not.toBe(0);
    expect(r.stdout + r.stderr).toMatch(/own terminal/);
  }
  expect(fs.readFileSync(path.join(root, '.specship', 'session', 'work.json'), 'utf-8')).toBe(before);
}

async function reqGate004A4(): Promise<void> {
  const smallPlan = path.join(root, 'plan.md');
  fs.writeFileSync(smallPlan, '1. Change `src/fee.ts` to add one.\n2. Extend `__tests__/fee.test.ts`.\n');
  setState('speccing', { requirement: 'REQ-PAY-001' });
  let started = 0;
  const r = await runBuild({
    projectRoot: root,
    requirement: 'REQ-PAY-001',
    planFile: smallPlan,
    runId: 'abcdef123456',
    startWorkflow: async () => {
      started++;
      return { status: 'running' };
    },
  });
  expect(r.ok, r.lines.join('\n')).toBe(true);
  expect(started).toBe(1);
  const s = readWorkState(root);
  expect(s.state).toBe('building');
  expect(s.approvals[0]).toMatchObject({ stage: 1 });
  expect(s.approvals[0].auto).toMatch(/small change/);

  const bigPlan = path.join(root, 'big.md');
  fs.writeFileSync(bigPlan, 'Edit `src/fee.ts`, `src/ledger.ts` and `src/invoice.ts`.\n');
  setState('speccing', { requirement: 'REQ-PAY-001' });
  const refused = await runBuild({ projectRoot: root, requirement: 'REQ-PAY-001', planFile: bigPlan, runId: 'r2', startWorkflow: async () => ({ status: 'running' }) });
  expect(refused.ok).toBe(false);
  expect(refused.lines.join('\n')).toContain('specship approve --spec REQ-PAY-001');
  expect(readWorkState(root).state).toBe('speccing');
}

// --- REQ-GATE-005 build ------------------------------------------------------------------

function reqGate005A1(): void {
  const v = validateWorkflow(parseYaml(fs.readFileSync(path.join(ROOT, 'src', 'workflows', 'defaults', `${BUILD_WORKFLOW}.yaml`), 'utf-8')));
  expect(v.ok, JSON.stringify(v.errors)).toBe(true);
  const wf = v.workflow!;
  expect(wf.worktree?.enabled).toBe(true);
  expect(wf.nodes.map((n) => n.id)).toEqual(['index_worktree', 'tests_first', 'fail_first', 'implement', 'static_gate', 'test_stage', 'review', 'report', 'final_approval', 'pull_request']);
  expect((wf.nodes.find((n) => n.id === 'fail_first') as GateNode).kind).toBe('gate');
  expect((wf.nodes.find((n) => n.id === 'static_gate') as GateNode).kind).toBe('gate');
  expect((wf.nodes.find((n) => n.id === 'test_stage') as GateNode).kind).toBe('gate');
  const review = wf.nodes.find((n) => n.id === 'review') as PromptNode;
  expect(review.allowed_tools).toBeDefined();
  expect(review.allowed_tools!.filter((t) => /write|edit|bash|shell|replace/i.test(t))).toEqual([]);
  expect(wf.nodes.filter((n) => n.kind === 'approval').map((n) => n.id)).toEqual(['final_approval']);
  expect(wf.nodes.find((n) => n.id === 'pull_request')!.depends_on).toEqual(['final_approval']);
}

function reqGate005A4(): void {
  const wf = validateWorkflow(parseYaml(fs.readFileSync(path.join(ROOT, 'src', 'workflows', 'defaults', `${BUILD_WORKFLOW}.yaml`), 'utf-8'))).workflow!;
  const testsFirst = wf.nodes.find((n) => n.id === 'tests_first') as PromptNode;
  expect(testsFirst.prompt).toMatch(/ONLY a stub with its\s+final signature whose body throws "not implemented"/);
  for (const lang of ['TypeScript', 'Java', 'Go', 'Python']) expect(testsFirst.prompt).toContain(lang);
  const failFirst = wf.nodes.find((n) => n.id === 'fail_first') as unknown as { run: string };
  expect(failFirst.run).toMatch(/build-failed\)\s*\n\s*echo "FAIL_FIRST=does-not-compile.*signature stub/);
}

function reqGate005A5(): void {
  const wf = validateWorkflow(parseYaml(fs.readFileSync(path.join(ROOT, 'src', 'workflows', 'defaults', `${BUILD_WORKFLOW}.yaml`), 'utf-8'))).workflow!;
  expect(wf.nodes[0]!.id).toBe('index_worktree');
  expect((wf.nodes[0] as unknown as { bash: string }).bash).toMatch(/\[ -f \.specship\/specship\.db \] \|\| \$SS init \./);
  const failFirst = wf.nodes.find((n) => n.id === 'fail_first') as unknown as { run: string };
  expect(failFirst.run.search(/\$SS sync/)).toBeGreaterThan(-1);
  expect(failFirst.run.search(/\$SS sync/)).toBeLessThan(failFirst.run.search(/\$SS stack test/));
  const gate = wf.nodes.find((n) => n.id === 'static_gate') as GateNode & { run: string };
  const ready = gate.run.search(/\$SS ready /);
  expect(gate.run.search(/\$SS sync/)).toBeGreaterThan(-1);
  expect(gate.run.search(/\$SS sync/)).toBeLessThan(ready);
  expect(gate.run).not.toMatch(/rm -rf \.specship/);
  const pr = wf.nodes.find((n) => n.id === 'pull_request') as { bash: string };
  expect(pr.bash.search(/git clean -fdxq -- \.specship/)).toBeGreaterThan(-1);
  expect(pr.bash.search(/git clean -fdxq -- \.specship/)).toBeLessThan(pr.bash.search(/\$SS ship/));
}

function reqGate005A6(): void {
  const wf = validateWorkflow(parseYaml(fs.readFileSync(path.join(ROOT, 'src', 'workflows', 'defaults', `${BUILD_WORKFLOW}.yaml`), 'utf-8'))).workflow!;
  const index = wf.nodes.find((n) => n.id === 'index_worktree') as unknown as { kind: string; bash: string; depends_on?: string[] };
  expect(index.kind).toBe('bash');
  expect(index.depends_on ?? []).toEqual([]);
  // A worktree the step could not index fails the run before any agent starts.
  expect(index.bash).toMatch(/INDEX=missing[^\n]*exit 1/);
  expect(wf.nodes.find((n) => n.id === 'tests_first')!.depends_on).toEqual(['index_worktree']);
}

function reqGate005A7(): void {
  const wf = validateWorkflow(parseYaml(fs.readFileSync(path.join(ROOT, 'src', 'workflows', 'defaults', `${BUILD_WORKFLOW}.yaml`), 'utf-8'))).workflow!;
  const tools = (id: string): string[] => {
    const n = wf.nodes.find((x) => x.id === id) as unknown as { allowed_tools?: string[]; fix_tools?: string[] };
    return n.allowed_tools ?? n.fix_tools ?? [];
  };
  for (const id of ['tests_first', 'fail_first', 'implement', 'static_gate', 'test_stage']) {
    expect(tools(id), id).toContain('specship_read');
    expect(tools(id), id).toContain('specship_edit');
  }
  expect(tools('review')).toContain('specship_read');
  expect(tools('review')).not.toContain('specship_edit');
}

async function reqGate005A2(): Promise<void> {
  setState('speccing', { requirement: 'REQ-PAY-001' });
  const refused = await runBuild({ projectRoot: root, requirement: 'REQ-PAY-001', runId: 'r0', startWorkflow: async () => ({ status: 'running' }) });
  expect(refused.ok).toBe(false);
  expect(refused.lines.join('\n')).toContain('specship approve');
  setState('approved', { requirement: 'REQ-PAY-001', approvals: [{ stage: 1, by: 'dev', at: new Date().toISOString() }] });
  let seen: { branchName: string; inputs: Record<string, string> } | undefined;
  await runBuild({ projectRoot: root, requirement: 'REQ-PAY-001', runId: 'abc123def', startWorkflow: async (i) => { seen = i; return { status: 'running' }; } });
  const s = readWorkState(root);
  expect(s.state).toBe('building');
  expect(s.runId).toBe('abc123def');
  expect(s.branch).toBe('feature/PROJ-7-req-pay-001-abc123');
  expect(seen?.branchName).toBe(s.branch);
  expect(seen?.inputs).toMatchObject({ SPEC_ID: 'REQ-PAY-001', JIRA_KEY: 'PROJ-7' });
}

async function reqGate005A3(): Promise<void> {
  setState('approved', { requirement: 'REQ-PAY-001', approvals: [{ stage: 1, by: 'dev', at: new Date().toISOString() }] });
  const r = await runBuild({
    projectRoot: root,
    requirement: 'REQ-PAY-001',
    runId: 'run-xyz',
    // The workflow's report node runs `specship work report`, then pauses at approval 2.
    startWorkflow: async () => {
      recordReport(root, '- Run `run-xyz`: running\n- Tests: 1 passed');
      return { status: 'paused' };
    },
  });
  expect(r.status).toBe('paused');
  const s = readWorkState(root);
  expect(s.state).toBe('awaiting-final');
  expect(s.reportSummary).toContain('1 passed');
  expect(r.lines.join('\n')).toContain('specship approve');
}

// --- REQ-GATE-006 ship ----------------------------------------------------------------------

function fakeShell(calls: string[][]): (c: string, a: string[]) => { status: number; stdout: string; stderr: string } {
  return (c, a) => {
    calls.push([c, ...a]);
    return { status: 0, stdout: '', stderr: '' };
  };
}

async function reqGate006A1(): Promise<void> {
  setState('awaiting-final', { requirement: 'REQ-PAY-001', branch: 'feature/x' });
  const calls: string[][] = [];
  const host = { name: 'stub', createPullRequest: async () => ({ ok: true as const, url: 'u' }) };
  const r = await runShip({ projectRoot: root, worktreePath: root, gitHost: host, shell: fakeShell(calls) });
  expect(r.ok).toBe(false);
  expect(r.reason).toBe('no-approval');
  expect(calls).toEqual([]);
}

async function reqGate006A2(): Promise<void> {
  setState('awaiting-final', {
    requirement: 'REQ-PAY-001',
    branch: 'feature/PROJ-7-req-pay-001-abc123',
    approvals: [{ stage: 2, by: 'dev', at: new Date().toISOString() }],
    reportSummary: '- Tests: 1 passed',
  });
  const calls: string[][] = [];
  const created: Array<{ title: string; body: string }> = [];
  const host = {
    name: 'Bitbucket Data Center',
    lastPullRequest: undefined as { id: number; url: string } | undefined,
    async createPullRequest(i: { branchName: string; title: string; body: string }) {
      created.push(i);
      host.lastPullRequest = { id: 12, url: 'http://bb/pr/12' };
      return { ok: true as const, url: 'http://bb/pr/12' };
    },
  };
  const transitions: string[][] = [];
  const r = await runShip({
    projectRoot: root,
    worktreePath: root,
    gitHost: host,
    jira: { client: { transitionIssue: async (k, t) => { transitions.push([k, t]); return { transitioned: t }; } }, inReview: 'In Review' },
    shell: fakeShell(calls),
  });
  expect(r.ok, r.lines.join('\n')).toBe(true);
  expect(calls).toContainEqual(['git', 'push', '-u', 'origin', 'feature/PROJ-7-req-pay-001-abc123']);
  expect(created[0].title.startsWith('PROJ-7: ')).toBe(true);
  expect(created[0].body).toContain('Jira: PROJ-7');
  expect(created[0].body).toContain('1 passed');
  expect(transitions).toEqual([['PROJ-7', 'In Review']]);
  const s = readWorkState(root);
  expect(s.state).toBe('shipped');
  expect(s.pullRequest).toEqual({ url: 'http://bb/pr/12', id: 12 });
}

async function reqGate006A3(): Promise<void> {
  setState('awaiting-final', { requirement: 'REQ-PAY-001', branch: 'feature/x', approvals: [{ stage: 2, by: 'dev', at: 'now' }] });
  const calls: string[][] = [];
  // A worktree with uncommitted stage output.
  const dirtyShell = (c: string, a: string[]) => {
    calls.push([c, ...a]);
    return { status: 0, stdout: a[0] === 'status' ? ' M src/pay.ts\n' : '', stderr: '' };
  };
  const r = await runShip({ projectRoot: root, worktreePath: root, gitHost: null, shell: dirtyShell });
  expect(r.ok, r.lines.join('\n')).toBe(true);
  expect(r.reason).toBe('local-only');
  expect(calls.some((c) => c[1] === 'commit')).toBe(true);
  expect(calls.filter((c) => c.includes('push'))).toEqual([]);
  expect(r.lines.join('\n')).toMatch(/committed on branch feature\/x.*nothing was pushed/s);
  expect(r.lines.join('\n')).toMatch(/git push -u origin feature\/x.*specship connect bitbucket/s);
  const s = readWorkState(root);
  expect(s.state).toBe('shipped');
  expect(s.pullRequest).toBeUndefined();
}

// --- REQ-GATE-007 work status -----------------------------------------------------------------

async function reqGate007A1(): Promise<void> {
  setState('awaiting-final', {
    requirement: 'REQ-PAY-001',
    stage: 'approval-2',
    ticket: { key: 'PROJ-7', summary: 'Charge a fee', fetched: true },
    approvals: [{ stage: 1, by: 'dev', at: 'now' }],
    scopeExpansion: ['src/extra.ts'],
    pullRequest: { url: 'http://bb/pr/3', id: 3 },
  });
  const text = formatWorkStatus(buildWorkStatus({ projectRoot: root, driftedLinks: 2, unsentEvents: 1 })).join('\n');
  for (const s of ['PROJ-7', 'REQ-PAY-001', 'awaiting-final', 'approval-2', 'approval 1 by dev', 'src/extra.ts', 'http://bb/pr/3']) expect(text).toContain(s);
  const r = await runCli(['work', '--json', '--path', root]);
  expect(r.status, r.stderr).toBe(0);
  const j = JSON.parse(r.stdout);
  expect(j).toMatchObject({ state: 'awaiting-final', stage: 'approval-2', requirement: 'REQ-PAY-001', scopeExpansion: ['src/extra.ts'] });
  expect(j.ticket.key).toBe('PROJ-7');
  expect(j.pullRequest.url).toBe('http://bb/pr/3');
}

async function reqGate007A2(): Promise<void> {
  const bare = await runCli(['work', '--json', '--path', root]);
  const j = JSON.parse(bare.stdout);
  expect(j.driftedLinks).toBeNull();
  expect(j.unsentEvents).toBeNull();
  expect(formatWorkStatus(j).join('\n')).toMatch(/unavailable/);
  fs.rmSync(path.join(root, '.specship'), { recursive: true, force: true });
  const cg = await SpecShip.init(root);
  cg.close();
  const inited = JSON.parse((await runCli(['work', '--json', '--path', root])).stdout);
  expect(inited.driftedLinks).toBe(0);
  expect(inited.unsentEvents).toBe(0);
}

// --- REQ-GATE-008 Gemini pack ------------------------------------------------------------------

function reqGate008A1(): void {
  for (const c of ['start', 'build', 'check', 'status']) expect(GOVERNANCE_TIER_COMMANDS).toContain(`specship/${c}.md`);
  const renders = geminiCommandSet(path.join(ROOT, 'commands'), ['specship/start.md', 'specship/build.md', 'specship/check.md', 'specship/status.md']);
  for (const r of renders) {
    expect(r.excluded, r.source).toBeUndefined();
    expect(r.toml).toContain('{{args}}');
    expect(r.toml).not.toMatch(/mcp__|\$ARGUMENTS/);
  }
}

function reqGate008A2(): void {
  const read = (n: string): string => fs.readFileSync(path.join(ROOT, 'commands', 'specship', `${n}.md`), 'utf-8');
  // CLITOOLS-DOC: the commands call the CLI through its MCP tools, not the shell.
  expect(read('start')).toContain('mcp__specship__specship_start');
  expect(read('build')).toContain('{command: "build"');
  expect(read('build')).toContain('specship approve');
  expect(read('build')).toMatch(/terminal/);
  expect(read('status')).toContain('mcp__specship__specship_work');
}

describe('GATE-DOC — the four commands', () => {
  it('REQ-GATE-003.A1: start with Jira records the issue and moves to speccing', reqGate003A1);
  it('REQ-GATE-003.A2: free text, or Jira unavailable, records the text and why nothing was fetched', reqGate003A2);
  it('REQ-GATE-003.A3: start refuses while building or awaiting-final; shipped starts a new cycle', reqGate003A3);
  it('REQ-GATE-004.A1: approval 1 needs a ready requirement and records who and when', reqGate004A1);
  it('REQ-GATE-004.A2: approval 2 only in awaiting-final; other states are named', reqGate004A2);
  it('REQ-GATE-004.A3: approve, reject and bypass refuse inside an agent shell', reqGate004A3, 60_000);
  it('REQ-GATE-004.A4: a small plan skips approval 1 automatically; a larger one asks for it', reqGate004A4);
  it('REQ-GATE-005.A1: the bundled specship-build workflow has the stages, gates and one approval', reqGate005A1);
  it('REQ-GATE-005.A4: stage 5 may add a not-implemented stub; fail-first names a compile break', reqGate005A4);
  it('REQ-GATE-005.A5: the first step indexes the worktree, fail-first and the gate sync it, stage 12 cleans it before ship', reqGate005A5);
  it('REQ-GATE-005.A7: stages that write list specship_read and specship_edit; review only reads', reqGate005A7);
  it('REQ-GATE-005.A6: tests-first waits for the indexing step, which fails the run when it cannot index', reqGate005A6);
  it('REQ-GATE-005.A2: build needs approval 1 and records the run and branch', reqGate005A2);
  it('REQ-GATE-005.A3: a run paused at approval 2 leaves awaiting-final with the report saved', reqGate005A3);
  it('REQ-GATE-006.A1: ship without approval 2 refuses and pushes nothing', reqGate006A1);
  it('REQ-GATE-006.A2: ship pushes, raises a key-titled PR, moves Jira and records shipped', reqGate006A2);
  it('REQ-GATE-006.A3: ship without Bitbucket commits locally, pushes nothing and finishes', reqGate006A3);
  it('REQ-GATE-007.A1: the status and --json name ticket, state, stage, approvals, scope and PR', reqGate007A1, 60_000);
  it('REQ-GATE-007.A2: counts are unavailable without a store and numbers with one', reqGate007A2, 60_000);
  it('REQ-GATE-008.A1: the governance tier ships start, build, check and status as Gemini TOML', reqGate008A1);
  it('REQ-GATE-008.A2: the commands call the CLI and leave approvals to the terminal', reqGate008A2);
});
