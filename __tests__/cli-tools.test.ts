/**
 * CLITOOLS-DOC: SpecShip's own CLI as MCP tools.
 *
 * The tools run the built CLI (dist/bin/specship.js) as a child process, so
 * these tests need `npm run build` first. Each run uses a temporary HOME, so
 * nothing reaches the developer's ~/.specship.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { ToolHandler } from '../src/mcp/tools';
import {
  CLI_DEVELOPER_ONLY, CLI_TOOL_NAMES, cliCommands, cliResult, cliRoute, cliShellRedirect, closest, decideCliRun, runCli, specshipCliPath,
} from '../src/mcp/cli-tools';
import { decideShell } from '../src/guard/guardrails';
import { renderGeminiPolicyToml } from '../src/installer/targets/gemini';

const CLI = specshipCliPath();
const BUILT = fs.existsSync(CLI);
const T = 120_000;

let base: string;
let proj: string;
let origCwd: string;
const origEnv = { ...process.env };

const SPEC = `---
id: X-DOC
title: Refunds
---

<!-- id: X-DOC -->
# Refunds

<!-- id: REQ-X-001 -->
## Refunds MUST be capped

A refund above the cap is refused.

implementations:
  - src/cap.ts:cap

## Properties
<!-- id: REQ-X-001.P1 -->
- For every amount n, cap(n) is at most 10.

## Acceptance
<!-- id: REQ-X-001.A1 -->
- A refund of 12 is capped to 10.
`;

/** The CLI run the way a developer runs it: no agent markers. */
function cliAsDeveloper(args: string[]): { code: number; out: string } {
  const env = { ...process.env };
  for (const k of ['GEMINI_CLI', 'SPECSHIP_AGENT_TOOL', 'CLAUDECODE']) delete env[k];
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: proj, env: { ...env, NO_COLOR: '1' }, encoding: 'utf-8' });
  return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean; json: any }> {
  const res = await new ToolHandler(null).execute(name, args);
  const text = res.content.map((c) => c.text).join('\n');
  const start = text.indexOf('{');
  let json: any = null;
  try {
    json = start >= 0 ? JSON.parse(text.slice(start)) : null;
  } catch {
    json = null;
  }
  return { text, isError: res.isError === true, json };
}

const workState = (): any => JSON.parse(fs.readFileSync(path.join(proj, '.specship/session/work.json'), 'utf-8'));

beforeAll(async () => {
  if (!BUILT) return;
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-clitools-')));
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.SPECSHIP_NO_UPDATE_CHECK = '1';
  delete process.env.GEMINI_CLI;
  proj = path.join(base, 'proj');
  fs.mkdirSync(path.join(proj, 'specs'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'src'));
  fs.writeFileSync(path.join(proj, 'specs/x.md'), SPEC);
  fs.writeFileSync(path.join(proj, 'src/cap.ts'), 'export function cap(n: number): number {\n  return Math.min(n, 10);\n}\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: proj });
  const init = await runCli(['init', '.'], proj, 60_000);
  expect(init.code, init.output).toBe(0);
  origCwd = process.cwd();
  process.chdir(proj);
}, T);

afterAll(() => {
  if (!BUILT) return;
  process.chdir(origCwd);
  process.env = { ...origEnv };
  fs.rmSync(base, { recursive: true, force: true });
});

// ----------------------------------------------------------------- REQ-CLITOOLS-001

async function reqCliTools001A1(): Promise<void> {
  fs.writeFileSync(path.join(proj, 'specs/bad.md'), '# No id marker here\n\nSome text.\n');
  try {
    const tool = await call('specship_lint');
    // Findings are the tool's answer, not a failed call (REQ-TOOLFIT-003).
    expect(tool.isError).toBe(false);
    const cli = spawnSync(process.execPath, [CLI, 'lint', '--json'], { cwd: proj, encoding: 'utf-8' });
    expect(cli.status).not.toBe(0);
    expect(tool.json.exitCode).toBe(cli.status);
    expect(tool.json.result).toEqual(JSON.parse(cli.stdout));
    expect(JSON.stringify(tool.json.result)).toContain('spec_missing_id');
  } finally {
    fs.rmSync(path.join(proj, 'specs/bad.md'));
  }
}

async function reqCliTools001A2(): Promise<void> {
  fs.appendFileSync(path.join(proj, 'src/cap.ts'), 'export function refundLimitFor(n: number): number {\n  return cap(n);\n}\n');
  const r = await call('specship_sync');
  expect(r.isError, r.text).toBe(false);
  expect(r.text).toMatch(/Synced 1 changed file/);
  expect(r.text).toMatch(/Modified: 1/);
  expect(r.text).not.toMatch(/\x1b/); // no terminal colour codes
  const found = cliAsDeveloper(['query', 'refundLimitFor']);
  expect(found.out).toContain('refundLimitFor');
}

async function reqCliTools001A3(): Promise<void> {
  const r = await call('specship_start', { ticket: 'Add refund limits' });
  expect(r.isError, r.text).toBe(false);
  expect(workState().state).toBe('speccing');
  const w = await call('specship_work');
  expect(w.json.result.state).toBe('speccing');
  expect(JSON.stringify(w.json.result)).toContain('Add refund limits');
}

async function reqCliTools001A6(): Promise<void> {
  if (workState().state === 'idle') await call('specship_start', { ticket: 'Add refund limits' });
  const r = await call('specship_work', { action: 'reset' });
  expect(r.isError, r.text).toBe(false);
  const ws = workState();
  expect(ws.state).toBe('idle');
  expect(ws.history.at(-1)).toMatchObject({ to: 'idle', command: 'reset' });
}

async function reqCliTools001A4(): Promise<void> {
  const r = await call('specship_ready', { specId: 'REQ-NOPE-001' });
  // The readiness report is the answer (REQ-TOOLFIT-003): READY=no and why.
  expect(r.isError).toBe(false);
  expect(r.text.split('\n')[0]).toBe('READY=no REQ-NOPE-001');
  expect(r.text).toContain('no spec with id REQ-NOPE-001');
  // An input is a value, never an option for the CLI.
  const opt = await call('specship_ready', { specId: '--path=/etc' });
  expect(opt.isError).toBe(true);
  expect(opt.text).toMatch(/looks like an option/);
}

async function reqCliTools001A5(): Promise<void> {
  const dir = path.join(proj, 'target/surefire-reports');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'TEST-CalcTest.xml'), '<testsuite name="CalcTest"><testcase classname="CalcTest" name="adds"/></testsuite>');
  const tool = await call('specship_verify', { report: 'target/surefire-reports/TEST-CalcTest.xml' });
  const cli = cliAsDeveloper(['verify', '--report', 'target/surefire-reports/TEST-CalcTest.xml', '--json']);
  expect(tool.json.exitCode).toBe(cli.code);
  expect(tool.text).toMatch(/"cases": 1|case/);
  fs.writeFileSync(path.join(base, 'outside.xml'), '<testsuite/>');
  const out = await call('specship_verify', { report: '../outside.xml' });
  expect(out.isError).toBe(true);
  expect(out.text).toMatch(/outside the project/);
}

// ----------------------------------------------------------------- REQ-CLITOOLS-002

async function reqCliTools002A1(): Promise<void> {
  const ledger = path.join(proj, 'specs/ledgers/REQ-X-001.yaml');
  const r = await call('specship_cli_run', { command: 'properties', args: ['ledger', 'REQ-X-001', '--write'] });
  expect(r.isError, r.text).toBe(false);
  const byTool = fs.readFileSync(ledger, 'utf-8');
  fs.rmSync(ledger);
  expect(cliAsDeveloper(['properties', 'ledger', 'REQ-X-001', '--write']).code).toBe(0);
  expect(fs.readFileSync(ledger, 'utf-8')).toBe(byTool);
}

async function reqCliTools002A2(): Promise<void> {
  // A fake headless agent, so the run starts without a model.
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const gemini = path.join(bin, 'gemini');
  fs.writeFileSync(gemini, `#!${process.execPath}
process.stdin.resume();
process.stdin.on('end', () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  out({ type: 'init', session_id: 'fake', model: 'gemini-fake' });
  out({ type: 'message', role: 'assistant', content: 'PLAN: nothing', delta: true });
  out({ type: 'result', status: 'success', stats: { duration_ms: 1 } });
});
`, { mode: 0o755 });
  process.env.SPECSHIP_GEMINI_BIN = gemini;
  process.env.SPECSHIP_WORKFLOW_AGENT = 'gemini';
  const started = Date.now();
  const r = await call('specship_cli_run', { command: 'workflow', args: ['run', 'spec-implement', '--input', 'SPEC_ID=REQ-X-001'] });
  expect(Date.now() - started).toBeLessThan(6_000);
  expect(r.isError, r.text).toBe(false);
  expect(r.json.runId).toMatch(/\S/);
  expect(r.json.log).toMatch(/^\.specship[\\/]cli-runs[\\/]/);
  const runs = await call('specship_cli_run', { command: 'workflow', args: ['runs', '--json'] });
  const listed = (runs.json.result as Array<{ id: string; status: string }>).find((x) => x.id === r.json.runId);
  expect(listed?.status).toMatch(/\S/);
  await call('specship_cli_run', { command: 'workflow', args: ['cancel', r.json.runId] });
}

async function reqCliTools002A3(): Promise<void> {
  const before = fs.readFileSync(path.join(proj, '.specship/session/work.json'), 'utf-8');
  for (const [command, args] of [['workflow', ['approve', 'r1']], ['tools', ['add', 'x', '--', 'make']], ['nexus', ['connect']]] as const) {
    const r = await call('specship_cli_run', { command, args: [...args] });
    expect(r.isError, command).toBe(true);
    expect(r.text).toContain(`specship ${command} ${args[0]}`);
    expect(r.text).toContain('in their own terminal');
  }
  expect(fs.readFileSync(path.join(proj, '.specship/session/work.json'), 'utf-8')).toBe(before);
  expect(fs.existsSync(path.join(proj, 'specship.config.json'))).toBe(false);
}

async function reqCliTools002A4(): Promise<void> {
  for (const command of ['install', 'frobnicate']) {
    const r = await call('specship_cli_run', { command });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('specship_help');
  }
  expect(decideCliRun('knowledge', ['purge'])).toMatchObject({ allow: false });
  expect(decideCliRun('knowledge', [])).toMatchObject({ allow: false });
  expect(decideCliRun('sync', [])).toMatchObject({ allow: false }); // has its own tool
}

async function reqCliTools002A5(): Promise<void> {
  const marker = path.join(proj, 'pwned');
  for (const evil of [`REQ-X-001; touch ${marker}`, `REQ-X-001 | touch ${marker}`, `REQ-X-001 && touch ${marker}`, `REQ-X-001\ntouch ${marker}`]) {
    const r = await call('specship_cli_run', { command: 'properties', args: ['ledger', evil] });
    expect(r.text).toContain('REQ-X-001'); // the CLI saw it as one (unknown) id
  }
  expect(fs.existsSync(marker)).toBe(false);
}

async function reqCliTools002A6(): Promise<void> {
  const hang = path.join(base, 'hang.js');
  fs.writeFileSync(hang, "console.log('started'); setInterval(() => {}, 1000);\n");
  const t0 = Date.now();
  const run = await runCli(['anything'], proj, 800, undefined, hang);
  expect(Date.now() - t0).toBeLessThan(10_000);
  expect(run.timedOut).toBe(true);
  const res = cliResult('anything', run);
  expect(res.isError).toBe(true);
  expect(res.content[0]!.text).toMatch(/stopped after 10 minutes/);
  expect(res.content[0]!.text).toContain('started');
}

// ----------------------------------------------------------------- REQ-CLITOOLS-003

async function reqCliTools003A1(): Promise<void> {
  for (const key of Object.keys(CLI_DEVELOPER_ONLY)) {
    const [command, sub] = key.split(' ');
    const d = decideCliRun(command, sub ? [sub] : []);
    expect(d.allow, key).toBe(false);
    if (!d.allow) {
      expect(d.reason, key).toContain(`specship ${key}`);
      expect(d.reason, key).toContain('in their own terminal');
    }
  }
  // A flag in front does not hide the subcommand.
  expect(decideCliRun('workflow', ['--json', 'approve', 'r1'])).toMatchObject({ allow: false });
  expect(decideCliRun('reflect', ['--yes', 'apply', 'abc123'])).toMatchObject({ allow: false });
  expect(decideCliRun('memory', ['remove', 'm1', '--yes'])).toMatchObject({ allow: false });
  // The capture side of /specship:learn stays open, its title is not a subcommand.
  expect(decideCliRun('reflect', ['--capture', '--title', 'apply'])).toMatchObject({ allow: true });
  expect(decideCliRun('memory', ['capture'])).toMatchObject({ allow: true });
  // No typed tool carries one: actions are a closed set and inputs are values.
  expect((await call('specship_work', { action: 'approve' })).isError).toBe(true);
  expect((await call('specship_start', { ticket: '--help' })).isError).toBe(true);
}

async function reqCliTools003A2(): Promise<void> {
  const r = await call('specship_help');
  // One line per command (REQ-TOOLFIT-003): the developer's commands follow their heading.
  const [mine, theirs] = r.text.split("The developer's alone, in their own terminal:");
  expect(theirs).toBeDefined();
  for (const key of Object.keys(CLI_DEVELOPER_ONLY).filter((k) => !k.includes(' '))) {
    const row = theirs!.split('\n').find((l) => l.startsWith(`${key}: `));
    expect(row, key).toBeDefined();
    expect(row!.slice(key.length + 2), key).toMatch(/\S/);
    expect(row, key).not.toContain(' | call: ');
    expect(mine!.split('\n').some((l) => l.startsWith(`${key}: `)), key).toBe(false);
  }
  for (const sub of ['workflow approve', 'tools add', 'nexus connect', 'telemetry configure']) expect(theirs).toContain(sub);
}

function reqCliTools003A3(): void {
  const d = decideShell('specship approve');
  expect(d).toMatchObject({ allow: false, rule: 'G8' });
  expect(d.reason).toMatch(/cannot approve, reject or bypass/);
}

// ----------------------------------------------------------------- REQ-CLITOOLS-004

/** Commands the help would show as unmapped. */
const unmapped = (names: readonly string[]): string[] => names.filter((n) => cliRoute(n) === null);

async function reqCliTools004A1(): Promise<void> {
  const names = (await cliCommands(proj)).map((c) => c.name);
  expect(names.length).toBeGreaterThan(50);
  // The parse covers the commands registered in the source too.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/bin/specship.ts'), 'utf-8');
  for (const m of src.matchAll(/\nprogram\s*\n\s*\.command\('([a-z][\w-]*)/g)) expect(names, m[1]).toContain(m[1]);
  expect(unmapped(names)).toEqual([]);
  expect(unmapped([...names, 'frobnicate'])).toEqual(['frobnicate']); // a new command with no mapping fails
  const help = await call('specship_help');
  expect(help.text).not.toContain('(no tool)');
  for (const n of names) expect(help.text.split('\n').filter((l) => l.startsWith(`${n}: `)).length, n).toBe(1);
}

async function reqCliTools004A2(): Promise<void> {
  const r = await call('specship_help', { command: 'properties' });
  expect(r.isError).toBe(false);
  expect(r.json.usage).toMatch(/Usage: specship properties/);
  expect(r.json.call).toContain('specship_cli_run {command: "properties"');
  expect(r.json.allowedSubcommands).toEqual(['harvest', 'prompt', 'ledger', 'check']);
}

async function reqCliTools004A3(): Promise<void> {
  const r = await call('specship_help', { command: 'lnit' });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/Closest: .*lint/);
  expect(closest('nope', ['init', 'index', 'lint', 'pulse'])).toHaveLength(3);
}

// ----------------------------------------------------------------- REQ-CLITOOLS-005

function reqCliTools005A1(): void {
  expect(decideShell('specship sync')).toMatchObject({ allow: false, rule: 'SHELL' });
  expect(decideShell('specship sync').reason).toContain('specship_sync {}');
  expect(decideShell('specship properties ledger REQ-X-001 --write').reason)
    .toContain('specship_cli_run {command: "properties", args: ["ledger", "REQ-X-001", "--write"]}');
  expect(cliShellRedirect(['specship', 'ready', 'REQ-A-001', '--json'])).toContain('specship_ready {specId: "REQ-A-001"}');
  expect(cliShellRedirect(['specship', 'work', 'stage', 'implement'])).toContain('specship_work {action: "stage", stage: "implement"}');
}

function reqCliTools005A2(): void {
  expect(decideShell('specship approve').rule).toBe('G8');
  expect(decideShell('specship install').allow).toBe(true);
  expect(cliShellRedirect(['specship', 'install'])).toBeNull();
  expect(cliShellRedirect(['specship', 'tools', 'add', 'x'])).toBeNull();
}

function reqCliTools005A3(): void {
  const r = cliAsDeveloper(['sync']);
  expect(r.code, r.out).toBe(0);
}

function reqCliTools005A4(): void {
  const toml = renderGeminiPolicyToml();
  const allowed = toml.split('[[rule]]').slice(1)
    .filter((r) => r.includes('mcpName = "specship"') && r.includes('decision = "allow"'))
    .flatMap((r) => [...(/toolName = \[([^\]]*)\]/.exec(r)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]!));
  expect(allowed).toContain('specship_lint');
  expect(allowed).toContain('specship_help');
  expect(allowed).not.toContain('specship_cli_run');
  expect(allowed).not.toContain('specship_work');
  expect(CLI_TOOL_NAMES).toContain('specship_cli_run');
}

// ----------------------------------------------------------------- REQ-CLITOOLS-006

/** `specship <command>` lines in shipped prompts that a tool covers. */
function shellInstructions(roots: string[]): string[] {
  const root = path.join(__dirname, '..');
  const hits: string[] = [];
  const walk = (d: string): void => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      // hooks.json holds commands the host runs itself, not the agent.
      else if (/\.(md|toml|json)$/.test(e.name) && e.name !== 'hooks.json') {
        fs.readFileSync(f, 'utf-8').split('\n').forEach((line, i) => {
          for (const m of line.matchAll(/(?<![\w./:-])specship ([a-z][\w-]*(?: [^\s`'"|;&)]+)*)/g)) {
            if (cliShellRedirect(['specship', ...m[1]!.split(' ')])) hits.push(`${path.relative(root, f)}:${i + 1}: specship ${m[1]}`);
          }
        });
      }
    }
  };
  for (const r of roots) walk(path.join(root, r));
  return hits;
}

function reqCliTools006A1(): void {
  expect(shellInstructions(['commands', 'skills', 'agents', 'gemini-extension'])).toEqual([]);
  // The scan does find the forms the prompts used before.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-scan-'));
  try {
    const rel = path.relative(path.join(__dirname, '..'), tmp);
    fs.writeFileSync(path.join(tmp, 'x.md'), 'Run `specship sync`, then `specship properties ledger REQ-A-001 --write`.\n```bash\nspecship workflow run spec-fix --input SPEC_ID=X\n```\n');
    expect(shellInstructions([rel])).toHaveLength(3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function reqCliTools006A2(): void {
  const root = path.join(__dirname, '..');
  expect(fs.readFileSync(path.join(root, 'commands/specship/start.md'), 'utf-8')).toContain('`specship approve --spec <REQ>`');
  expect(fs.readFileSync(path.join(root, 'commands/specship/build.md'), 'utf-8')).toContain('`specship reject --reason');
}

describe.skipIf(!BUILT)('SpecShip CLI as MCP tools (CLITOOLS-DOC)', () => {
  it('specship_lint returns the CLI findings and fails on an error (REQ-CLITOOLS-001.A1)', reqCliTools001A1, T);
  it('specship_sync syncs a change, without colour codes (REQ-CLITOOLS-001.A2)', reqCliTools001A2, T);
  it('specship_start opens a ticket and specship_work reports it (REQ-CLITOOLS-001.A3)', reqCliTools001A3, T);
  it('specship_work reset returns to idle and keeps the history (REQ-CLITOOLS-001.A6)', reqCliTools001A6, T);
  it('specship_ready fails for an unknown id; inputs are never options (REQ-CLITOOLS-001.A4)', reqCliTools001A4, T);
  it('specship_verify ingests a report inside the project only (REQ-CLITOOLS-001.A5)', reqCliTools001A5, T);
  it('specship_cli_run writes the same ledger as the CLI (REQ-CLITOOLS-002.A1)', reqCliTools002A1, T);
  it('a workflow run starts in the background and returns its run id (REQ-CLITOOLS-002.A2)', reqCliTools002A2, T);
  it('approvals, declared commands and credentials are refused (REQ-CLITOOLS-002.A3)', reqCliTools002A3, T);
  it('a command outside the allowlist is refused, naming specship_help (REQ-CLITOOLS-002.A4)', reqCliTools002A4, T);
  it('shell metacharacters in an argument stay one literal argument (REQ-CLITOOLS-002.A5)', reqCliTools002A5, T);
  it('a command past the time limit is stopped with its output so far (REQ-CLITOOLS-002.A6)', reqCliTools002A6, T);
  it('every developer-only command is refused (REQ-CLITOOLS-003.A1)', reqCliTools003A1, T);
  it('specship_help lists developer-only commands as CLI-only (REQ-CLITOOLS-003.A2)', reqCliTools003A2, T);
  it('the G8 shell refusal of specship approve is unchanged (REQ-CLITOOLS-003.A3)', reqCliTools003A3);
  it('every CLI command has exactly one mapping (REQ-CLITOOLS-004.A1)', reqCliTools004A1, T);
  it('specship_help for a command gives its usage and call (REQ-CLITOOLS-004.A2)', reqCliTools004A2, T);
  it('specship_help for an unknown command names the closest ones (REQ-CLITOOLS-004.A3)', reqCliTools004A3, T);
  it('specship commands in the agent shell are redirected to their tool (REQ-CLITOOLS-005.A1)', reqCliTools005A1);
  it('G8 and developer-only commands keep their behaviour (REQ-CLITOOLS-005.A2)', reqCliTools005A2);
  it('the developer runs specship sync in their terminal as before (REQ-CLITOOLS-005.A3)', reqCliTools005A3, T);
  it('the Gemini policy trusts the read tools, not specship_cli_run (REQ-CLITOOLS-005.A4)', reqCliTools005A4);
  it('shipped prompts call the tools, not the shell (REQ-CLITOOLS-006.A1)', reqCliTools006A1);
  it('developer approve and reject instructions stay (REQ-CLITOOLS-006.A2)', reqCliTools006A2);
});
