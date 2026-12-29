/**
 * GUARD-DOC — guardrails G1 to G12 at the hook level: the pure decisions and
 * the `specship guard` hook path with Gemini CLI payloads.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyPrompt, decideMcpTool, decideRead, decideShell, decideWrite, recordEdit, routePrompt } from '../src/guard/guardrails';
import { runGuardHook, decideToolCall } from '../src/guard/hook';
import { readGuardEvents } from '../src/guard/events';
import { emptyWorkState, readWorkState, writeWorkState, workStatePath, type WorkState, type WorkStateName } from '../src/guard/work-state';
import { buildBitbucketPrDescription } from '../src/connectors/bitbucket';
import { buildWorkStatus, formatWorkStatus } from '../src/lifecycle/work';
import { runConnect } from '../src/connectors/connect';
import { GEMINI_CLI_TRAITS } from '../src/activation/hook-output';
import { tools } from '../src/mcp/tools';
import { BIN } from './helpers/telemetry-fixtures';
import { isolateConnectorEnv, startStub } from './connectors/fixtures/connector-stub-server';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  fs.mkdirSync(path.join(root, '.specship'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const STATES: WorkStateName[] = ['idle', 'speccing', 'approved', 'building', 'awaiting-final', 'shipped'];

function setState(state: WorkStateName, extra: Partial<WorkState> = {}): void {
  writeWorkState(root, { ...emptyWorkState(), state, ...extra });
}

function toolPayload(tool: string, input: Record<string, unknown>, event = 'BeforeTool'): string {
  return JSON.stringify({ hook_event_name: event, tool_name: tool, tool_input: input, cwd: root, session_id: 's' });
}

function promptPayload(prompt: string): string {
  return JSON.stringify({ hook_event_name: 'BeforeAgent', prompt, cwd: root, session_id: 's' });
}

// --- G1 / G3 ----------------------------------------------------------------

function reqGuard001A1(): void {
  for (const state of STATES) {
    setState(state);
    expect(routePrompt({ state: readWorkState(root), prompt: 'how does the gate node work?' }), state).toBeNull();
  }
  expect(classifyPrompt('add a retry to the Jenkins poll')).toBe('change');
  const idle = routePrompt({ state: emptyWorkState(), prompt: 'add a retry to the Jenkins poll' })!;
  expect(idle).toContain('/specship:start');
  expect(idle).toMatch(/do not edit source/i);
}

function reqGuard001A2(): void {
  const s: WorkState = { ...emptyWorkState(), state: 'building', requirement: 'REQ-PAY-001', stage: 'implement' };
  const criteria = [{ id: 'REQ-PAY-001.A1', text: 'A fee is one more than the amount.' }];
  const plain = routePrompt({ state: s, prompt: 'fix the off-by-one in the fee', criteria })!;
  expect(plain).toContain('REQ-PAY-001');
  expect(plain).toContain('REQ-PAY-001.A1: A fee is one more than the amount.');
  expect(plain).toContain('stage implement');
  expect(plain).not.toContain('G3');
  for (const p of ['also add a currency field', "while you're at it, add logging", 'add another endpoint for refunds']) {
    const scoped = routePrompt({ state: s, prompt: p, criteria })!;
    expect(scoped, p).toContain('G3');
    expect(scoped).toContain('/specship:spec triage');
  }
}

function reqGuard001A3(): void {
  setState('idle');
  const out = runGuardHook('prompt', promptPayload('add a retry to the Jenkins poll'));
  const parsed = JSON.parse(out);
  expect(parsed.hookSpecificOutput.hookEventName).toBe('BeforeAgent');
  expect(parsed.hookSpecificOutput.additionalContext).toContain('/specship:start');
  expect(parsed.decision).toBeUndefined();
  expect(runGuardHook('prompt', promptPayload('what is the work state?'))).toBe('');
}

// --- G2 / G7 ----------------------------------------------------------------

function reqGuard002A1(): void {
  for (const state of STATES) {
    const d = decideWrite(state, 'src/billing.ts');
    if (state === 'building') expect(d.allow).toBe(true);
    else {
      expect(d.allow, state).toBe(false);
      expect(d.rule).toBe('G2');
      expect(d.reason).toMatch(/\/specship:(start|build)|specship approve/);
    }
  }
  expect(decideWrite('idle', 'src/billing.ts').reason).toContain('/specship:start');
  expect(decideWrite('approved', 'src/billing.ts').reason).toContain('/specship:build');
}

function reqGuard002A2(): void {
  fs.writeFileSync(path.join(root, 'specship.config.json'), JSON.stringify({ guard: { allow: ['tools/scripts/**'] } }));
  for (const state of STATES) {
    setState(state);
    for (const ok of ['specs/x.md', 'docs/a.md', 'tools/scripts/gen.sh']) {
      expect(decideToolCall({ name: 'write_file', input: { file_path: ok } }, GEMINI_CLI_TRAITS, root, {}).allow, `${state} ${ok}`).toBe(true);
    }
    for (const bad of ['.specship/session/work.json', 'specship.config.json', '.gemini/settings.json', '.git/hooks/pre-commit', 'Jenkinsfile']) {
      const d = decideWrite({ state, bypass: true, projectRoot: root }, bad);
      expect(d.allow, `${state} ${bad}`).toBe(false);
      expect(d.rule).toBe('G7');
    }
  }
}

function reqGuard002A3(): void {
  setState('idle');
  const denied = JSON.parse(runGuardHook('tool', toolPayload('write_file', { file_path: path.join(root, 'src', 'a.ts'), content: 'x' })));
  expect(denied.decision).toBe('deny');
  expect(denied.reason).toContain('G2');
  const viaPath = JSON.parse(runGuardHook('tool', toolPayload('replace', { path: 'src/a.ts', old_string: 'a', new_string: 'b' })));
  expect(viaPath.decision).toBe('deny');
  setState('building');
  expect(runGuardHook('tool', toolPayload('write_file', { file_path: 'src/a.ts', content: 'x' }))).toBe('');
}

// --- G8 / G9 / G12 shell ------------------------------------------------------

function reqGuard003A1(): void {
  for (const cmd of ['git push origin feat', 'npm test && git push', 'git commit --no-verify -m x', 'git push --force-with-lease']) {
    const d = decideShell(cmd);
    expect(d.allow, cmd).toBe(false);
    expect(d.rule, cmd).toBe('G9');
    expect(d.reason).toMatch(/stage 12/);
    expect(d.reason).toMatch(/approval 2/);
  }
}

function reqGuard003A2(): void {
  for (const cmd of ['specship workflow approve r1', 'npx specship approve', 'specship bypass --reason x']) {
    const d = decideShell(cmd);
    expect(d.allow, cmd).toBe(false);
    expect(d.rule, cmd).toBe('G8');
  }
  const cred = decideShell('cat ~/.specship/bitbucket.json');
  expect(cred.allow).toBe(false);
  expect(cred.rule).toBe('G12');
}

function reqGuard003A3(): void {
  for (const cmd of ['git status', 'git log --oneline', 'npm test', 'specship --version', 'specship install', 'echo "git push is denied"']) {
    expect(decideShell(cmd).allow, cmd).toBe(true);
  }
}

// --- G5 search ---------------------------------------------------------------

function reqGuard005A1(): void {
  for (const tool of ['grep_search', 'glob']) {
    const out = JSON.parse(runGuardHook('tool', toolPayload(tool, { pattern: 'foo' }), { env: {} }));
    expect(out.decision).toBe('deny');
    expect(out.reason).toContain('specship_explore');
  }
}

function reqGuard005A2(): void {
  expect(runGuardHook('tool', toolPayload('grep_search', { pattern: 'foo' }), { env: { SPECSHIP_GEMINI_STRICT: '0' } })).toBe('');
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-bare-'));
  try {
    const payload = JSON.stringify({ hook_event_name: 'BeforeTool', tool_name: 'glob', tool_input: { pattern: '*' }, cwd: bare });
    expect(runGuardHook('tool', payload, { env: {} })).toBe('');
  } finally {
    fs.rmSync(bare, { recursive: true, force: true });
  }
}

// --- G6 record ---------------------------------------------------------------

function reqGuard006A1(): void {
  setState('building', { requirement: 'REQ-A-001', planFiles: ['src/a.ts', 'specs/a.md'] });
  const record = (p: string): string => runGuardHook('record', toolPayload('write_file', { file_path: p }, 'AfterTool'));
  record('src/b.ts');
  record('src/b.ts');
  record('src/a.ts');
  record('specs/new.md');
  expect(readWorkState(root).scopeExpansion).toEqual(['src/b.ts']);
  const s: WorkState = { ...emptyWorkState(), state: 'speccing', planFiles: ['src/a.ts'] };
  expect(recordEdit(s, 'src/c.ts')).toBeNull();
}

function reqGuard006A2(): void {
  setState('awaiting-final', { requirement: 'REQ-A-001', scopeExpansion: ['src/b.ts'] });
  const text = formatWorkStatus(buildWorkStatus({ projectRoot: root, driftedLinks: 0, unsentEvents: 0 })).join('\n');
  expect(text).toContain('src/b.ts');
  expect(buildBitbucketPrDescription({ issueKey: 'PROJ-1', scopeExpansion: readWorkState(root).scopeExpansion })).toContain('src/b.ts');
}

// --- G8 approvals ------------------------------------------------------------

function reqGuard007A1(): void {
  expect(tools.map((t) => t.name).filter((n) => /approve/i.test(n))).toEqual([]);
}

function runCli(args: string[], env: Record<string, string>): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], { env: { ...process.env, ...env }, timeout: 60_000 }, (err, stdout, stderr) => {
      resolve({ status: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

async function reqGuard007A2(): Promise<void> {
  setState('speccing', { requirement: 'REQ-A-001' });
  const before = fs.readFileSync(workStatePath(root), 'utf-8');
  for (const args of [['approve', '--spec', 'REQ-A-001'], ['reject', '--reason', 'x'], ['bypass', '--reason', 'x']]) {
    const r = await runCli([...args, '--path', root], { GEMINI_CLI: '1' });
    expect(r.status, args.join(' ')).not.toBe(0);
    expect(r.stdout + r.stderr).toMatch(/own terminal/);
  }
  expect(fs.readFileSync(workStatePath(root), 'utf-8')).toBe(before);
}

// --- G10 connector tools -----------------------------------------------------

function reqGuard008A1(): void {
  for (const name of ['specship_jira_transition', 'mcp_specship_specship_jira_publish', 'mcp__specship__specship_jira_start']) {
    const d = decideMcpTool(name);
    expect(d.allow, name).toBe(false);
    expect(d.rule).toBe('G10');
  }
  expect(decideMcpTool('specship_jira_issue').allow).toBe(true);
  expect(decideMcpTool('specship_explore').allow).toBe(true);
  setState('building');
  const out = JSON.parse(runGuardHook('tool', toolPayload('mcp_specship_specship_jira_transition', { key: 'PROJ-1' })));
  expect(out.decision).toBe('deny');
}

function reqGuard008A2(): void {
  expect(tools.map((t) => t.name).filter((n) => /bitbucket|jenkins|sonar/i.test(n))).toEqual([]);
}

// --- G12 credentials -----------------------------------------------------------

function reqGuard009A1(): void {
  const home = os.homedir();
  for (const p of ['~/.specship/bitbucket.json', path.join(home, '.specship', 'bitbucket.json')]) {
    const d = decideRead(p, []);
    expect(d.allow, p).toBe(false);
    expect(d.rule).toBe('G12');
  }
  expect(decideRead('src/a.ts', []).allow).toBe(true);
  const custom = path.join(root, 'elsewhere', 'jenkins-creds.json');
  const out = JSON.parse(runGuardHook('tool', toolPayload('read_file', { absolute_path: custom }), { env: { SPECSHIP_JENKINS_CONFIG: custom } }));
  expect(out.decision).toBe('deny');
}

async function reqGuard009A2(): Promise<void> {
  const iso = isolateConnectorEnv();
  const stub = await startStub();
  const TOKEN = 'echo-me-token-777888';
  try {
    // The stub echoes the request headers back in an error body.
    stub.setRoute('GET /rest/api/1.0/projects/P/repos/R', (req) => ({ status: 401, body: { errors: [{ message: JSON.stringify(req.headers) }] } }));
    const r = await runConnect('bitbucket', { baseUrl: stub.url, token: TOKEN, project: 'P', repo: 'R', cwd: root });
    expect(r.ok).toBe(false);
    expect(r.lines.join('\n')).not.toContain(TOKEN);
    stub.setRoute('GET /rest/api/1.0/projects/P/repos/R', (req) => ({ status: 500, raw: String(req.headers.authorization) }));
    const r2 = await runConnect('bitbucket', { testOnly: true, cwd: root });
    expect(r2.lines.join('\n')).not.toContain(TOKEN);
  } finally {
    await stub.close();
    iso.restore();
  }
}

// --- fail-open and events ------------------------------------------------------

function reqGuard011A1(): void {
  expect(runGuardHook('tool', '{"hook_event_name":"BeforeTool"')).toBe('');
  expect(runGuardHook('tool', JSON.stringify({ hook_event_name: 'BeforeTool', cwd: root }))).toBe('');
  const errors = readGuardEvents(root).filter((e) => e.type === 'guard_error');
  expect(errors.length).toBeGreaterThanOrEqual(1);
  // A decision path that throws (here, the clock) still lets the call through and is logged.
  const before = readGuardEvents(root).filter((e) => e.type === 'guard_error').length;
  const out = runGuardHook('tool', toolPayload('write_file', { file_path: 'src/a.ts' }), {
    now: () => {
      throw new Error('clock');
    },
  });
  expect(out).toBe('');
  expect(readGuardEvents(root).filter((e) => e.type === 'guard_error').length).toBe(before + 1);
}

function reqGuard011A2(): void {
  setState('idle');
  const secretContent = 'SECRET-FILE-BODY-123';
  runGuardHook('tool', toolPayload('write_file', { file_path: 'src/a.ts', content: secretContent }));
  runGuardHook('prompt', promptPayload('add a retry PROMPT-TEXT-456'));
  const denies = readGuardEvents(root).filter((e) => e.type === 'deny');
  expect(denies.length).toBe(1);
  expect(denies[0]).toMatchObject({ rule: 'G2', tool: 'write_file', state: 'idle' });
  const raw = fs.readFileSync(path.join(root, '.specship', 'session', 'guard-events.jsonl'), 'utf-8');
  expect(raw).not.toContain(secretContent);
  expect(raw).not.toContain('PROMPT-TEXT-456');
}

function reqGuard011A3(): void {
  const planFiles = Array.from({ length: 5000 }, (_, i) => `src/mod${i}/file${i}.ts`);
  setState('building', { requirement: 'REQ-A-001', planFiles });
  const s = readWorkState(root);
  let worst = 0;
  const time = (fn: () => unknown): void => {
    const t = process.hrtime.bigint();
    fn();
    worst = Math.max(worst, Number(process.hrtime.bigint() - t) / 1e6);
  };
  for (let i = 0; i < 1000; i++) {
    time(() => decideWrite({ state: s.state, bypass: false, projectRoot: root }, `src/mod${i}/x.ts`));
    time(() => recordEdit(s, `src/new${i}.ts`, root));
    time(() => routePrompt({ state: s, prompt: `also add feature ${i}` }));
    time(() => decideShell(`npm test && git status && echo ${i}`));
  }
  expect(worst).toBeLessThan(150);
  worst = 0;
  for (let i = 0; i < 50; i++) time(() => runGuardHook('tool', toolPayload('write_file', { file_path: `src/mod${i}/x.ts` })));
  expect(worst).toBeLessThan(150);
  expect(readGuardEvents(root).filter((e) => e.type === 'guard_error')).toEqual([]);
}

describe('GUARD-DOC — guardrails', () => {
  it('REQ-GUARD-001.A1: a question passes in every state; a change in idle is sent to /specship:start', reqGuard001A1);
  it('REQ-GUARD-001.A2: in building the requirement, criteria and stage are injected; new scope goes to triage', reqGuard001A2);
  it('REQ-GUARD-001.A3: the prompt hook answers with additionalContext under its own event and never denies', reqGuard001A3);
  it('REQ-GUARD-002.A1: source writes are denied outside building, naming the next command', reqGuard002A1);
  it('REQ-GUARD-002.A2: specs, docs and the allowlist always pass; guard files never do', reqGuard002A2);
  it('REQ-GUARD-002.A3: the tool hook answers a deny with a top-level decision and an allow with nothing', reqGuard002A3);
  it('REQ-GUARD-003.A1: pushes and --no-verify are denied as G9', reqGuard003A1);
  it('REQ-GUARD-003.A2: approvals are G8 and credential reads are G12', reqGuard003A2);
  it('REQ-GUARD-003.A3: ordinary commands pass', reqGuard003A3);
  it('REQ-GUARD-005.A1: grep_search and glob are denied in an indexed project', reqGuard005A1);
  it('REQ-GUARD-005.A2: an unindexed folder or SPECSHIP_GEMINI_STRICT=0 passes', reqGuard005A2);
  it('REQ-GUARD-006.A1: an out-of-plan source write is recorded once', reqGuard006A1);
  it('REQ-GUARD-006.A2: the status and the PR description list the out-of-plan paths', reqGuard006A2);
  it('REQ-GUARD-007.A1: no MCP tool can approve', reqGuard007A1);
  it('REQ-GUARD-007.A2: approve, reject and bypass refuse inside an agent shell and record nothing', reqGuard007A2, 60_000);
  it('REQ-GUARD-008.A1: the write-capable Jira tools are denied whatever the prefix', reqGuard008A1);
  it('REQ-GUARD-008.A2: no MCP tool names Bitbucket, Jenkins or SonarQube', reqGuard008A2);
  it('REQ-GUARD-009.A1: credential files are unreadable by the agent', reqGuard009A1);
  it('REQ-GUARD-009.A2: connect output never carries the token, even when the server echoes it', reqGuard009A2);
  it('REQ-GUARD-011.A1: a malformed payload or a throw fails open with a guard_error', reqGuard011A1);
  it('REQ-GUARD-011.A2: a denial is logged with rule, tool and state, never contents or prompt text', reqGuard011A2);
  it('REQ-GUARD-011.A3: decisions stay inside the 150 ms budget with 5,000 plan files', reqGuard011A3);
});
