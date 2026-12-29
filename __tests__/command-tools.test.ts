/**
 * CMD-DOC — shell commands no tool covers are collected, and the developer can
 * declare them as tools (REQ-CMD-001..007). The hook and the CLI run through
 * the built binary; the tool runs real programs.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { ToolHandler, tools, getStaticTools } from '../src/mcp/tools';
import { loadCommandTools, withCommandTools, watchCommandTools, COMMAND_TOOL_NAME } from '../src/mcp/command-tools';
import { recordShellCommand, shellLogPath, SHELL_LOG_MAX } from '../src/activation/shell-log';
import { renderGeminiPolicyToml, renderGeminiAdminPolicyToml } from '../src/installer/targets/gemini';
import { ReadOnlySpecShipTools } from '../src/mcp/readonly-tools';

const BIN = path.resolve(__dirname, '..', 'dist', 'bin', 'specship.js');
const T = 60_000;
let base: string;
let project: string;
let origCwd: string;

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-cmd-')));
  project = path.join(base, 'proj');
  fs.mkdirSync(path.join(project, '.specship'), { recursive: true });
  origCwd = process.cwd();
  process.chdir(project);
});

afterEach(() => {
  process.chdir(origCwd);
  fs.rmSync(base, { recursive: true, force: true });
});

const config = (cfg: Record<string, unknown>): void => fs.writeFileSync(path.join(project, 'specship.config.json'), JSON.stringify(cfg, null, 2));
const readConfig = (): any => JSON.parse(fs.readFileSync(path.join(project, 'specship.config.json'), 'utf-8'));
const records = (): Array<{ command: string; count: number }> => {
  try { return JSON.parse(fs.readFileSync(shellLogPath(project), 'utf-8')).commands; } catch { return []; }
};

function cli(args: string[], env: Record<string, string> = {}, input?: string) {
  const e: NodeJS.ProcessEnv = { ...process.env, SPECSHIP_NO_DAEMON: '1' };
  for (const k of ['GEMINI_CLI', 'SPECSHIP_AGENT_TOOL', 'SPECSHIP_NO_SHELL_LOG']) delete e[k];
  Object.assign(e, env);
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: project, env: e, encoding: 'utf-8', input });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Run SpecShip's shell hook the way Gemini CLI does after an approval. */
const hook = (command: string, env: Record<string, string> = {}, cwd = project) =>
  cli(['search-intercept'], env, JSON.stringify({ session_id: `s-${Math.random()}`, cwd, hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command } }));

const PODS = { run: ['kubectl', 'get', 'pods', '-n', '{namespace}'], description: 'List pods', params: { namespace: { description: 'the namespace' } } };

async function call(args: Record<string, unknown>) {
  const res = await new ToolHandler(null).execute(COMMAND_TOOL_NAME, args);
  return { text: res.content.map((c) => c.text).join('\n'), isError: res.isError === true };
}

// ------------------------------------------------------------------ REQ-CMD-001

async function reqCmd001A1(): Promise<void> {
  expect(hook('cd infra && kubectl get pods -n dev && git status').status).toBe(0);
  expect(records()).toEqual([expect.objectContaining({ command: 'kubectl get pods -n dev', count: 1 })]);
  hook('kubectl get pods -n dev');
  expect(records()).toEqual([expect.objectContaining({ command: 'kubectl get pods -n dev', count: 2 })]);
}

async function reqCmd001A2(): Promise<void> {
  recordShellCommand(project, 'curl -H "Authorization: Bearer abc123" https://x.example');
  recordShellCommand(project, 'psql --password=hunter2 db');
  recordShellCommand(project, 'mysql -uroot -psecret9 app');
  recordShellCommand(project, 'docker run -p 8080:80 nginx');
  const text = JSON.stringify(records());
  for (const secret of ['abc123', 'hunter2', 'secret9']) expect(text).not.toContain(secret);
  expect(text).toContain('-p 8080:80'); // a port, not a password
}

async function reqCmd001A3(): Promise<void> {
  recordShellCommand(project, 'make lint', { SPECSHIP_NO_SHELL_LOG: '1' });
  expect(fs.existsSync(shellLogPath(project))).toBe(false);
  const outside = path.join(base, 'plain');
  fs.mkdirSync(outside);
  const plain = hook('make lint', {}, outside);
  expect(plain.status).toBe(0);
  expect(plain.out).toBe('');
  expect(fs.existsSync(path.join(outside, '.specship'))).toBe(false);
  const off = hook('make lint', { SPECSHIP_NO_SHELL_LOG: '1' });
  expect(off.out).toBe('');
  expect(records()).toEqual([]);
  for (let i = 0; i < 600; i++) recordShellCommand(project, `tool${i} run`, {}, new Date(Date.UTC(2026, 0, 1, 0, 0, i)));
  const kept = records();
  expect(kept).toHaveLength(SHELL_LOG_MAX);
  expect(kept.some((r) => r.command === 'tool599 run')).toBe(true);
  expect(kept.some((r) => r.command === 'tool0 run')).toBe(false);
}

// ------------------------------------------------------------------ REQ-CMD-002

async function reqCmd002A1(): Promise<void> {
  for (let i = 0; i < 3; i++) recordShellCommand(project, 'kubectl get pods');
  recordShellCommand(project, 'make lint');
  const r = cli(['shell', 'report']);
  expect(r.status).toBe(0);
  expect(r.out.indexOf('kubectl get pods')).toBeLessThan(r.out.indexOf('make lint'));
  expect(r.out).toMatch(/3×\s+kubectl get pods/);
  expect(r.out).toContain('specship tools add kubectl-get-pods -- kubectl get pods');
  expect(JSON.parse(cli(['shell', 'report', '--json']).out).commands).toHaveLength(2);
  expect(cli(['shell', 'report', '--clear']).status).toBe(0);
  const empty = cli(['shell', 'report']);
  expect(empty.status).toBe(0);
  expect(empty.out).toMatch(/No shell commands recorded/);
}

// ------------------------------------------------------------------ REQ-CMD-003

async function reqCmd003A1(): Promise<void> {
  config({ commands: { pods: PODS, lint: { run: ['make', 'lint'] } } });
  const { commands, warnings } = loadCommandTools(project);
  expect(warnings).toEqual([]);
  expect(commands.map((c) => c.name)).toEqual(['lint', 'pods']);
  expect(Object.keys(commands.find((c) => c.name === 'pods')!.params)).toEqual(['namespace']);
}

async function reqCmd003A2(): Promise<void> {
  const bad: Record<string, unknown> = {
    'Bad Name': { run: ['make'] },
    empty: { run: [] },
    shell: { run: ['bash', '-c', 'x'] },
    cmdexe: { run: ['cmd.exe', '/c', 'x'] },
    launcher: { run: ['sudo', 'make'] },
    inline: { run: ['node', '-e', 'x'] },
    push: { run: ['git', '-C', 'x', 'push'] },
    approve: { run: ['specship', 'approve', 'X'] },
    outside: { run: ['make'], folder: '../out' },
    fast: { run: ['make'], timeoutSeconds: 1 },
    stray: { run: ['make'], params: { nope: {} } },
  };
  config({ commands: { ...bad, ok: { run: ['make', 'lint'] } } });
  const { commands, warnings } = loadCommandTools(project);
  expect(commands.map((c) => c.name)).toEqual(['ok']);
  for (const name of Object.keys(bad)) expect(warnings.some((w) => w.includes(`commands.${name}`)), name).toBe(true);
  fs.writeFileSync(path.join(project, 'specship.config.json'), '{ not json');
  const broken = loadCommandTools(project);
  expect(broken.commands).toEqual([]);
  expect(broken.warnings.join(' ')).toMatch(/not valid JSON/);
}

// ------------------------------------------------------------------ REQ-CMD-004

async function reqCmd004A1(): Promise<void> {
  config({ git: { protectedBranches: ['main'] } });
  const add = cli(['tools', 'add', 'pods', '--description', 'List pods', '--', 'kubectl', 'get', 'pods', '-n', '{namespace}']);
  expect(add.status, add.out).toBe(0);
  expect(readConfig().commands.pods.run).toEqual(['kubectl', 'get', 'pods', '-n', '{namespace}']);
  expect(readConfig().git).toEqual({ protectedBranches: ['main'] });
  expect(cli(['tools', 'list']).out).toContain('pods');
  const rm = cli(['tools', 'remove', 'pods']);
  expect(rm.status, rm.out).toBe(0);
  expect(readConfig().commands).toEqual({});
  expect(readConfig().git).toEqual({ protectedBranches: ['main'] });
}

async function reqCmd004A2(): Promise<void> {
  config({ commands: { pods: PODS } });
  const before = fs.readFileSync(path.join(project, 'specship.config.json'), 'utf-8');
  const cases: Array<[string[], Record<string, string>, RegExp]> = [
    [['tools', 'add', 'pods', '--', 'kubectl', 'get', 'svc'], {}, /--force/],
    [['tools', 'add', 'tests', '--', 'mvn', 'test'], {}, /specship_yolo_mvn_test/],
    [['tools', 'add', 'sh', '--', 'bash', '-c', 'x'], {}, /shell/],
    [['tools', 'add', 'lint', '--', 'make', 'lint'], { GEMINI_CLI: '1' }, /refused/],
  ];
  for (const [args, env, msg] of cases) {
    const r = cli(args, env);
    expect(r.status, args.join(' ')).not.toBe(0);
    expect(r.out, args.join(' ')).toMatch(msg);
    expect(fs.readFileSync(path.join(project, 'specship.config.json'), 'utf-8')).toBe(before);
  }
}

// ------------------------------------------------------------------ REQ-CMD-005

async function reqCmd005A1(): Promise<void> {
  const dir = path.join(project, 'tools');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'print-args.js'), 'console.log(JSON.stringify(process.argv.slice(2)));\n');
  fs.writeFileSync(path.join(dir, 'fail.js'), 'console.log("broken"); process.exit(3);\n');
  config({ commands: {
    'echo-ns': { run: [process.execPath, 'print-args.js', '-n', '{namespace}'], folder: 'tools' },
    broken: { run: [process.execPath, 'fail.js'], folder: 'tools' },
  } });
  const ok = await call({ name: 'echo-ns', params: { namespace: 'dev' } });
  expect(ok.isError, ok.text).toBe(false);
  expect(ok.text.trim()).toBe('["-n","dev"]');
  const bad = await call({ name: 'broken' });
  expect(bad.isError).toBe(true);
  expect(bad.text).toContain('broken');
  expect(bad.text).toMatch(/3/);
}

async function reqCmd005A2(): Promise<void> {
  const marker = path.join(project, 'ran.txt');
  fs.writeFileSync(path.join(project, 'touch.js'), `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x');\n`);
  config({ commands: { touch: { run: [process.execPath, 'touch.js', '{namespace}'] } } });
  for (const args of [
    { name: 'nope' },
    { name: 'touch' },
    { name: 'touch', params: { namespace: 'dev; rm -rf /' } },
    { name: 'touch', params: { namespace: '--all' } },
    { name: 'touch', params: { namespace: 'dev', other: 'x' } },
  ]) {
    const r = await call(args);
    expect(r.isError, JSON.stringify(args)).toBe(true);
    expect(r.text, JSON.stringify(args)).toMatch(/Refused/);
  }
  expect(fs.existsSync(marker)).toBe(false);
}

// ------------------------------------------------------------------ REQ-CMD-006

async function reqCmd006A1(): Promise<void> {
  expect(withCommandTools(tools, project).some((t) => t.name === COMMAND_TOOL_NAME)).toBe(false);
  expect(getStaticTools(project).some((t) => t.name === COMMAND_TOOL_NAME)).toBe(false);
  config({ commands: { pods: PODS, lint: { run: ['make', 'lint'] } } });
  for (const list of [withCommandTools(tools, project), getStaticTools(project)]) {
    const def = list.find((t) => t.name === COMMAND_TOOL_NAME)!;
    expect(def).toBeDefined();
    expect(def.inputSchema.properties.name!.enum).toEqual(['lint', 'pods']);
    expect(def.description).toContain('pods');
    expect(def.description).toContain('lint');
    expect(def.description).toContain('namespace');
  }
}

async function reqCmd006A2(): Promise<void> {
  config({ commands: { lint: { run: ['make', 'lint'] } } });
  let calls = 0;
  const stop = watchCommandTools(project, () => { calls++; }, 100);
  try {
    await new Promise((r) => setTimeout(r, 300));
    config({ commands: { lint: { run: ['make', 'lint'] }, pods: PODS } });
    const start = Date.now();
    while (calls === 0 && Date.now() - start < 5000) await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(1);
    // Same commands, rewritten with other formatting: no call.
    fs.writeFileSync(path.join(project, 'specship.config.json'), JSON.stringify({ commands: { pods: PODS, lint: { run: ['make', 'lint'] } } }));
    await new Promise((r) => setTimeout(r, 800));
    expect(calls).toBe(1);
  } finally {
    stop();
  }
}

// ------------------------------------------------------------------ REQ-CMD-007

async function reqCmd007A1(): Promise<void> {
  for (const toml of [renderGeminiPolicyToml(), renderGeminiAdminPolicyToml()]) {
    const allow = toml.split('[[rule]]').find((r) => r.includes('mcpName = "specship"') && r.includes('decision = "allow"'))!;
    expect(allow).toContain(`"${COMMAND_TOOL_NAME}"`);
  }
  expect(ReadOnlySpecShipTools).not.toContain(COMMAND_TOOL_NAME);
  config({ commands: { pods: PODS } });
  const hinted = hook('kubectl get pods -n dev');
  expect(hinted.out).toContain(COMMAND_TOOL_NAME);
  expect(hinted.out).toContain('pods');
  expect(records()).toEqual([]);
  const other = hook('kubectl get svc');
  expect(other.out).not.toContain(COMMAND_TOOL_NAME);
  expect(records().map((r) => r.command)).toEqual(['kubectl get svc']);
}

describe('CMD-DOC — collecting shell commands (REQ-CMD-001, 002)', () => {
  it('REQ-CMD-001.A1: uncovered parts are recorded and counted; cd and covered commands are not', reqCmd001A1, T);
  it('REQ-CMD-001.A2: secrets are redacted before anything is written', reqCmd001A2);
  it('REQ-CMD-001.A3: off switch, outside a project, and the 500-record cap', reqCmd001A3, T);
  it('REQ-CMD-002.A1: the report lists by count with a tools add line; --json and --clear', reqCmd002A1, T);
});

describe('CMD-DOC — declaring and running commands (REQ-CMD-003..007)', () => {
  it('REQ-CMD-003.A1: valid entries load with their parameters', reqCmd003A1);
  it('REQ-CMD-003.A2: each refused entry is named and the rest still load', reqCmd003A2);
  it('REQ-CMD-004.A1: tools add, list and remove keep the rest of the config', reqCmd004A1, T);
  it('REQ-CMD-004.A2: duplicates, covered commands, shells and agent shells are refused', reqCmd004A2, T);
  it('REQ-CMD-005.A1: a declared command runs with its parameter; a failure is an error', reqCmd005A1, T);
  it('REQ-CMD-005.A2: unknown names and bad parameters are refused before anything runs', reqCmd005A2, T);
  it('REQ-CMD-006.A1: the definition lists the declared commands, and is absent with none', reqCmd006A1);
  it('REQ-CMD-006.A2: a change of commands calls back within 5 s; a same-content rewrite does not', reqCmd006A2, T);
  it('REQ-CMD-007.A1: the policies allow the tool, and the hook points at it', reqCmd007A1, T);
});
