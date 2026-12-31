/**
 * GUARD-DOC REQ-GUARD-004 (G4 fail-first) and REQ-GUARD-010 (G11 static gate,
 * G13 no emit tool) — checked on the bundled `specship-build` workflow by
 * running its shell steps against a fake `specship` CLI.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateWorkflow, type BashNode, type GateNode, type WorkflowDefinition } from '../src/workflows/schemas/workflow';
import { TELEMETRY_TOOLS } from '../src/telemetry/mcp-server';
import { runStackTests } from '../src/stacks/run';

const YAML_PATH = path.join(__dirname, '..', 'src', 'workflows', 'defaults', 'specship-build.yaml');
let wf: WorkflowDefinition;
let dir: string;
let fakeCli: string;

beforeAll(() => {
  const v = validateWorkflow(parseYaml(fs.readFileSync(YAML_PATH, 'utf-8')));
  expect(v.ok, JSON.stringify(v.errors)).toBe(true);
  wf = v.workflow!;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-wf-'));
  fakeCli = path.join(dir, 'fake-specship.js');
  // A stand-in CLI: `stack test` prints FAKE_MARKER; `ready|lint|suppressions`
  // exit with FAKE_FAIL_<CMD> (default 0); everything else exits 0.
  fs.writeFileSync(
    fakeCli,
    `const [cmd, sub] = process.argv.slice(2);
if (cmd === 'stack' && sub === 'test') { if (process.env.FAKE_MARKER) console.log('VERIFY_RESULT=' + process.env.FAKE_MARKER); process.exit(process.env.FAKE_MARKER === 'ran-and-passed' ? 0 : 1); }
const code = Number(process.env['FAKE_FAIL_' + String(cmd).toUpperCase()] || 0);
console.log(cmd + ' exit ' + code);
process.exit(code);
`,
  );
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function node<T>(id: string): T {
  const n = wf.nodes.find((x) => x.id === id);
  expect(n, id).toBeDefined();
  return n as T;
}

function runScript(script: string, env: Record<string, string>): { status: number; out: string } {
  const text = script.replace(/\$CONTEXT/g, dir).replace(/\$INPUT\.SPEC_ID/g, 'REQ-X-001').replace(/\$RUN_ID/g, 'run1');
  const r = spawnSync('bash', ['-c', text], {
    cwd: dir,
    encoding: 'utf-8',
    env: { ...process.env, SPECSHIP_CLI_NODE: process.execPath, SPECSHIP_CLI_SCRIPT: fakeCli, ...env },
  });
  return { status: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

function reqGuard004A1(): void {
  expect(node<BashNode>('implement').depends_on).toEqual(['fail_first']);
  expect(node<GateNode>('fail_first').depends_on).toEqual(['tests_first']);
}

function reqGuard004A2(): void {
  const script = node<GateNode>('fail_first').run;
  const failed = runScript(script, { FAKE_MARKER: 'ran-and-failed' });
  expect(failed.status, failed.out).toBe(0);
  expect(failed.out).toContain('FAIL_FIRST=seen-failing');
  for (const marker of ['ran-and-passed', 'env-failed', 'build-failed', '']) {
    const r = runScript(script, { FAKE_MARKER: marker });
    expect(r.status, `${marker || 'missing'}: ${r.out}`).not.toBe(0);
  }
  expect(runScript(script, { FAKE_MARKER: 'ran-and-passed' }).out).toContain('a test passed before the code existed');
}

function reqGuard004A3(): void {
  const gate = node<GateNode>('fail_first');
  expect(gate.kind).toBe('gate');
  expect(gate.max_attempts).toBe(2);
  // The fix may read and write files, and nothing that runs code.
  expect(gate.fix_tools).toEqual(['specship_read', 'specship_edit', 'specship_spec', 'specship_ready', 'Read', 'Edit']);
  for (const part of ['$GATE_OUTPUT', 'does-not-compile', 'no-tests', 'passed-before-code', 'Do NOT write implementation code']) {
    expect(gate.fix!.replace(/\s+/g, ' '), part).toContain(part);
  }
}

function reqGuard004A4(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-build-'));
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { build: 'tsc --noEmit', test: 'vitest run' } }));
    fs.mkdirSync(path.join(dir, 'node_modules'));
    const shown: string[] = [];
    const res = runStackTests({
      projectRoot: dir,
      onOutput: (t) => shown.push(t),
      exec: (argv) =>
        argv.join(' ') === 'npm run build --if-present'
          ? { code: 2, stdout: '__tests__/a.test.ts(641,3): error TS1184: Modifiers cannot appear here.\n', stderr: '', notFound: false }
          : { code: 0, stdout: '10.0.0', stderr: '', notFound: false },
    });
    expect(res.result).toBe('build-failed');
    expect(shown.join('')).toContain('error TS1184: Modifiers cannot appear here.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function reqGuard010A1(): void {
  const gate = node<GateNode>('static_gate');
  expect(gate.kind).toBe('gate');
  expect(gate.run).toMatch(/ready \$INPUT\.SPEC_ID[\s\S]*&&[\s\S]*lint[\s\S]*&&[\s\S]*suppressions/);
  expect(runScript(gate.run, {}).status).toBe(0);
  for (const cmd of ['READY', 'LINT', 'SUPPRESSIONS']) {
    const r = runScript(gate.run, { [`FAKE_FAIL_${cmd}`]: '1' });
    expect(r.status, `${cmd}: ${r.out}`).not.toBe(0);
  }
}

function reqGuard010A2(): void {
  const names = TELEMETRY_TOOLS.map((t) => t.name).sort();
  expect(names).toEqual(['telemetry_flush', 'telemetry_preview', 'telemetry_report', 'telemetry_status']);
  expect(names.filter((n) => /emit/.test(n))).toEqual([]);
}

describe('GUARD-DOC — guards inside the build workflow', () => {
  it('REQ-GUARD-004.A1: implement waits for fail_first, which waits for tests_first', reqGuard004A1);
  it('REQ-GUARD-004.A2: fail_first passes only on ran-and-failed', reqGuard004A2);
  it('REQ-GUARD-004.A3: fail_first is a gate whose fix may edit the tests, twice at most', reqGuard004A3);
  it('REQ-GUARD-004.A4: a build that fails shows what the compiler printed', reqGuard004A4);
  it('REQ-GUARD-010.A1: the static gate runs ready, lint and suppressions and fails if any fails', reqGuard010A1);
  it('REQ-GUARD-010.A2: the telemetry MCP tools are status, preview, report and flush — none emits', reqGuard010A2);
});
