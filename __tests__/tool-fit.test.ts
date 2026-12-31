/**
 * TOOLFIT-DOC: tools that fit a small model.
 *
 * The CLI-backed tools run the built CLI (dist/bin/specship.js), so these
 * tests need `npm run build` first. Each run uses a temporary HOME.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fc from 'fast-check';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { DatabaseConnection } from '../src/db';
import { ALWAYS_LISTED_TOOLS, ToolHandler, applyLiteTierTrim, getStaticTools, tools } from '../src/mcp/tools';
import { cliResult, decideCliRun, runCli, specshipCliPath } from '../src/mcp/cli-tools';
import { readBatch } from '../src/mcp/batch-tools';
import { ARG_ALIASES, READ_CALL_BYTES, RESULT_MAX_CHARS, fitResult, normalizeToolArgs } from '../src/mcp/tool-fit';
import { decideShell } from '../src/guard/guardrails';
import { SHELL_REDIRECTS, redirectFor, denyMessageFor } from '../src/mcp/shell-redirects';
import { refreshGeminiPolicy, renderGeminiPolicyToml } from '../src/installer/targets/gemini';
import { LITE_SERVER_INSTRUCTIONS, SERVER_INSTRUCTIONS, STANDARD_SERVER_INSTRUCTIONS, resolveServerInstructions, serverInstructionsFor } from '../src/mcp/server-instructions';
import { modelTier } from '../src/mcp/model-context';
import { searchText, searchWords } from '../src/mcp/project-files';

const CLI = specshipCliPath();
const BUILT = fs.existsSync(CLI);
const T = 120_000;

let base: string;
let proj: string;
let origCwd: string;
const origEnv = { ...process.env };

const SPEC = `---
id: T-DOC
title: Refunds
depth: legacy — a fixture
---

<!-- id: T-DOC -->
# Refunds

<!-- id: REQ-T-001 -->
## Refunds MUST be capped

A refund above the cap is refused.

implementations:
  - src/cap.ts:cap

properties: none — one fixed value; the example pins it

## Acceptance
<!-- id: REQ-T-001.A1 -->
- A refund of 12 is capped to 10.
`;

type Called = { text: string; parts: string[]; isError: boolean };

async function call(name: string, args: Record<string, unknown> = {}): Promise<Called> {
  const res = await new ToolHandler(null).execute(name, args);
  const parts = res.content.map((c) => c.text);
  return { text: parts.join('\n'), parts, isError: res.isError === true };
}

const bytes = (parts: string[]): number => parts.reduce((n, p) => n + Buffer.byteLength(p, 'utf-8'), 0);
const write = (rel: string, content: string): void => {
  fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true });
  fs.writeFileSync(path.join(proj, rel), content);
};

beforeAll(async () => {
  if (!BUILT) return;
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-toolfit-')));
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.SPECSHIP_NO_UPDATE_CHECK = '1';
  process.env.SPECSHIP_PORTAL = '0';
  delete process.env.GEMINI_CLI;
  proj = path.join(base, 'proj');
  fs.mkdirSync(path.join(proj, 'specs'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'src'));
  fs.writeFileSync(path.join(proj, 'specs/t.md'), SPEC);
  fs.writeFileSync(path.join(proj, 'src/cap.ts'), 'export function cap(n: number): number {\n  return Math.min(n, 10);\n}\n');
  fs.writeFileSync(path.join(proj, 'a.txt'), 'one\ntwo\n');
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

// ----------------------------------------------------------------- REQ-TOOLFIT-001

function reqToolfit001A1(): void {
  expect(normalizeToolArgs('specship_explore', { terms: ['loyalty', 'points'] })).toEqual({ query: 'loyalty points' });
  expect(normalizeToolArgs('specship_explore', { query: 'a', terms: ['b'] })).toEqual({ query: 'a' });
  for (const tool of ['specship_work', 'specship_lint', 'specship_god_git_status']) {
    expect(normalizeToolArgs(tool, { project_path: 'x' }).projectPath).toBe('x');
  }
  expect(normalizeToolArgs('specship_ready', { spec_id: 'REQ-T-001' })).toEqual({ specId: 'REQ-T-001' });
  expect(normalizeToolArgs('specship_lint', { path: 'specs/t.md' })).toEqual({ paths: ['specs/t.md'] });
}

async function reqToolfit001A2(): Promise<void> {
  for (const args of [{ paths: ['a.txt'] }, { path: 'a.txt' }, { files: ['a.txt'] }]) {
    const r = await call('specship_read', args);
    expect(r.isError, JSON.stringify(args)).toBe(false);
    expect(r.text).toContain('1\tone');
    expect(r.text).toContain('2\ttwo');
  }
  const unknown = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`zz${i}`, String(i)]));
  for (const name of ['specship_x', `specship_${'x'.repeat(55)}`]) {
    expect([10, 64]).toContain(name.length);
    expect(normalizeToolArgs(name, {})).toEqual({});
    expect(normalizeToolArgs(name, unknown)).toEqual(unknown);
  }
}

async function reqToolfit001A3(): Promise<void> {
  const shapes: Array<Record<string, unknown>> = [
    { command: 'properties ledger', options: ['REQ-T-001'] },
    { args: ['properties', 'ledger', 'REQ-T-001'] },
    { command: 'specship properties', args: ['ledger', 'REQ-T-001'] },
  ];
  for (const s of shapes) {
    const a = normalizeToolArgs('specship_cli_run', s);
    const d = decideCliRun(a.command, a.args);
    expect(d.allow, JSON.stringify(s)).toBe(true);
    if (d.allow) expect(d.argv).toEqual(['properties', 'ledger', 'REQ-T-001']);
  }
  const viaRunner = await call('specship_cli_run', { command: 'help', args: [] });
  const direct = await call('specship_help', {});
  expect(viaRunner.isError).toBe(false);
  expect(viaRunner.text).toBe(direct.text);
}

async function reqToolfit001A4(): Promise<void> {
  const r = await call('specship_cli_run', {});
  expect(r.isError).toBe(true);
  expect(r.text).toContain('specship_cli_run {command: "properties"');
}

async function reqToolfit001A5(): Promise<void> {
  const flat = await call('specship_edit', { path: 'n.txt', fileContent: 'x' });
  expect(flat.isError, flat.text).toBe(false);
  expect(fs.readFileSync(path.join(proj, 'n.txt'), 'utf-8')).toBe('x');
  const named = await call('specship_edit', { edits: [{ file: 'm.txt', newContent: 'y' }] });
  expect(named.isError, named.text).toBe(false);
  expect(fs.readFileSync(path.join(proj, 'm.txt'), 'utf-8')).toBe('y');
  const created = await call('specship_edit', { edits: [{ file: 'k.txt', newText: 'z' }] });
  expect(created.isError, created.text).toBe(false);
  expect(fs.readFileSync(path.join(proj, 'k.txt'), 'utf-8')).toBe('z');
  // The same shape on a file that exists would replace it whole: refused.
  expect((await call('specship_edit', { edits: [{ file: 'k.txt', newText: 'other' }] })).isError).toBe(true);
  expect(fs.readFileSync(path.join(proj, 'k.txt'), 'utf-8')).toBe('z');
  const noPath = await call('specship_edit', { edits: [{ newContent: 'z' }] });
  expect(noPath.isError).toBe(true);
  expect(noPath.text).toContain('{path: "specs/x.md"');
  const sub = normalizeToolArgs('specship_cli_run', { command: 'properties', subcommandArgs: ['ledger', 'REQ-T-001'] });
  const d = decideCliRun(sub.command, sub.args);
  expect(d.allow && d.argv).toEqual(['properties', 'ledger', 'REQ-T-001']);
}

async function reqToolfit003A4(): Promise<void> {
  const body = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  const r = await call('specship_edit', { edits: [{ path: 'new.txt', content: body }] });
  expect(r.isError, r.text).toBe(false);
  expect(r.text.length).toBeLessThanOrEqual(400);
  expect(r.text).toContain('created, 300 lines');
}

function reqToolfit001P1(): void {
  const toolNames = Object.keys(ARG_ALIASES);
  const names = [...new Set(Object.values(ARG_ALIASES).flatMap((t) => [...Object.keys(t), ...Object.values(t).flat()])), 'project_path', 'projectPath', 'command'];
  const value = fc.oneof(fc.string({ maxLength: 12 }), fc.array(fc.string({ maxLength: 8 }), { maxLength: 4 }));
  const key = fc.oneof(fc.constantFrom(...names), fc.string({ minLength: 1, maxLength: 6 }).map((s) => `zz${s}`));
  fc.assert(
    fc.property(fc.constantFrom(...toolNames), fc.dictionary(key, value, { maxKeys: 20 }), (tool, input) => {
      const once = normalizeToolArgs(tool, input);
      expect(normalizeToolArgs(tool, once)).toEqual(once);
      for (const schemaName of Object.keys(ARG_ALIASES[tool]!)) {
        if (!(schemaName in input) || tool === 'specship_cli_run') continue;
        const given = input[schemaName];
        const kept = once[schemaName];
        expect(Array.isArray(kept) ? kept.join(' ') : kept).toBe(Array.isArray(given) ? given.join(' ') : given);
      }
    }),
    { numRuns: 300 },
  );
}

// ----------------------------------------------------------------- REQ-TOOLFIT-002

async function reqToolfit002A1(): Promise<void> {
  const link = path.join(base, 'link');
  fs.symlinkSync(proj, link, 'dir');
  for (const projectPath of [link, '.']) {
    const r = await call('specship_work', { projectPath });
    expect(r.isError, `${projectPath}: ${r.text}`).toBe(false);
  }
}

async function reqToolfit002A2(): Promise<void> {
  const other = path.join(base, 'other');
  fs.mkdirSync(other, { recursive: true });
  const outside = await call('specship_work', { projectPath: other });
  expect(outside.isError).toBe(true);
  expect(outside.text).toContain('outside the project');
  const long = `/${'p'.repeat(4095)}`;
  expect(long.length).toBe(4096);
  expect((await call('specship_work', { projectPath: long })).isError).toBe(true);
}

// ----------------------------------------------------------------- REQ-TOOLFIT-003

async function reqToolfit003A1(): Promise<void> {
  write('specs/bad.md', '# No id marker here\n\nSome text.\n');
  try {
    const bad = await call('specship_lint', { paths: ['specs/bad.md'] });
    expect(bad.isError, bad.text).toBe(false);
    expect(bad.text).toContain('"exitCode":1');
    expect(/\n {2}/.test(bad.text)).toBe(false);
  } finally {
    fs.rmSync(path.join(proj, 'specs/bad.md'));
  }
  const clean = await call('specship_lint', { paths: ['specs/t.md'] });
  expect(clean.isError, clean.text).toBe(false);
  expect(clean.text).toContain('"exitCode":0');
  const missing = await call('specship_lint', { paths: ['specs/none.md'] });
  expect(missing.isError).toBe(false);
  expect(missing.text).toContain('lint_path_not_found');
  const empty = cliResult('lint', { code: 255, output: '', truncated: false, timedOut: false }, true);
  expect(empty.isError).toBe(true);
}

async function reqToolfit003A2(): Promise<void> {
  // Not ready: the spec declares no test plan and its symbol is not linked yet.
  write('specs/open.md', SPEC.replace(/T-DOC/g, 'O-DOC').replace(/REQ-T-001/g, 'REQ-O-001').replace('- A refund of 12 is capped to 10.', '- A refund is capped [needs review].'));
  try {
    await call('specship_sync', {});
    const r = await call('specship_ready', { specId: 'REQ-O-001' });
    expect(r.isError, r.text).toBe(false);
    expect(r.text.split('\n')[0]).toMatch(/^READY=no\b/);
  } finally {
    fs.rmSync(path.join(proj, 'specs/open.md'));
    await call('specship_sync', {});
  }
}

async function reqToolfit003A3(): Promise<void> {
  const help = await call('specship_help', {});
  expect(help.isError).toBe(false);
  expect(help.text.length).toBeLessThanOrEqual(12_000);
  const lines = help.text.split('\n');
  expect(lines.filter((l) => l.startsWith('properties: ')).length).toBe(1);
  const withCall = lines.filter((x) => x.includes(' | call: '));
  expect(withCall.length).toBeGreaterThan(10);
  for (const l of withCall) expect(l.split(' | call: ').length, l).toBe(2);
  const whole = 'x'.repeat(RESULT_MAX_CHARS);
  expect(RESULT_MAX_CHARS).toBe(36_000);
  expect(fitResult({ content: [{ type: 'text', text: whole }] }).content[0]!.text).toBe(whole);
}

// ----------------------------------------------------------------- REQ-TOOLFIT-004

const fileOf = (lines: number, lineBytes: number): string =>
  Array.from({ length: lines }, (_, i) => `${String(i + 1).padStart(6, '0')} ${'x'.repeat(lineBytes - 8)}`).join('\n') + '\n';

/** Follow the read-on calls; return every numbered line seen, and each result's size. */
function readAll(first: unknown): { lines: string[]; sizes: number[]; calls: number } {
  const lines: string[] = [];
  const sizes: number[] = [];
  let files: unknown = first;
  let calls = 0;
  while (files) {
    const r = readBatch(proj, files);
    calls++;
    expect(r.isError).not.toBe(true);
    const parts = r.content.map((c) => c.text);
    sizes.push(bytes(parts));
    for (const p of parts) {
      for (const l of p.split('\n')) {
        const m = /^\s*\d+\t(.*)$/.exec(l);
        if (m) lines.push(m[1]!);
      }
    }
    const next = /^specship_read (\{.*\})$/m.exec(parts.join('\n'));
    files = next ? (JSON.parse(next[1]!) as { files: unknown }).files : null;
    if (calls > 50) throw new Error('read-on did not end');
  }
  return { lines, sizes, calls };
}

function reqToolfit004A1(): void {
  expect(READ_CALL_BYTES).toBe(57_344);
  for (const n of [1, 2, 3]) write(`big/f${n}.txt`, fileOf(100, 100));
  const three = readBatch(proj, ['big/f1.txt', 'big/f2.txt', 'big/f3.txt']);
  expect(three.isError).not.toBe(true);
  expect(three.content.length).toBe(3);
  expect(bytes(three.content.map((c) => c.text))).toBeLessThanOrEqual(READ_CALL_BYTES);
  const thirty = Array.from({ length: 30 }, (_, i) => `small/s${i}.txt`);
  for (const f of thirty) write(f, `${'y'.repeat(99)}\n`);
  expect(readBatch(proj, thirty).content.length).toBe(30);
  write('empty.txt', '');
  const empty = readBatch(proj, ['empty.txt']);
  expect(empty.isError).not.toBe(true);
  expect(empty.content.length).toBe(1);
}

function reqToolfit004A2(): void {
  const big = fileOf(1200, 100);
  expect(Buffer.byteLength(big)).toBe(120_000);
  write('big/long.txt', big);
  const first = readBatch(proj, ['big/long.txt']);
  expect(bytes(first.content.map((c) => c.text))).toBeLessThanOrEqual(READ_CALL_BYTES);
  expect(first.content.map((c) => c.text).join('\n')).toContain('"start_line"');
  const all = readAll(['big/long.txt']);
  expect(all.lines).toEqual(big.trimEnd().split('\n'));
  expect(all.calls).toBe(3);
  for (const s of all.sizes) expect(s).toBeLessThanOrEqual(READ_CALL_BYTES);

  write('big/a50.txt', fileOf(500, 100));
  write('big/b30.txt', fileOf(300, 100));
  const two = readAll(['big/a50.txt', 'big/b30.txt']);
  expect(two.lines.length).toBe(800);
  expect(two.calls).toBe(2);
  const head = readBatch(proj, ['big/a50.txt', 'big/b30.txt']).content.map((c) => c.text);
  expect(head[0]).toContain('big/a50.txt (500 lines)');
  expect(head.join('\n')).toMatch(/specship_read \{"files":\[\{"path":"big\/b30\.txt"/);
}

function reqToolfit004A3(): void {
  write('big/c45.txt', fileOf(450, 100));
  const r = readBatch(proj, ['big/c45.txt']);
  expect(r.isError).not.toBe(true);
  expect(r.content.length).toBe(2);
  for (const c of r.content) expect(c.text.length).toBeLessThanOrEqual(RESULT_MAX_CHARS);
  expect(readAll(['big/c45.txt']).lines.length).toBe(450);
}

function reqToolfit004A4(): void {
  const long = `${'a'.repeat(14_000)}${'b'.repeat(36_000)}`;
  const shaped = fitResult({ content: [{ type: 'text', text: long }] }).content[0]!.text;
  expect(shaped.length).toBeLessThanOrEqual(36_200);
  expect(shaped.startsWith('a'.repeat(6_000))).toBe(true);
  expect(shaped.split('\n').some((l) => l.startsWith('[…') && l.includes('14000'))).toBe(true);
  expect(shaped.endsWith('b'.repeat(30_000))).toBe(true);
  const exact = 'c'.repeat(36_000);
  expect(fitResult({ content: [{ type: 'text', text: exact }] }).content[0]!.text).toBe(exact);
  const missing = readBatch(proj, ['no/such.txt']);
  expect(missing.isError).toBe(true);
}

function reqToolfit004P1(): void {
  fc.assert(
    fc.property(fc.array(fc.string({ maxLength: 2000 }).map((s) => s.replace(/[\n\r\0]/g, ' ')), { maxLength: 300 }), (lines) => {
      const body = lines.length ? `${lines.join('\n')}\n` : '';
      write('prop/p.txt', body);
      // A file whose only line is empty reads as one empty line.
      const expected = body === '' ? [''] : lines;
      const all = readAll(['prop/p.txt']);
      expect(all.lines).toEqual(expected);
      for (const s of all.sizes) expect(s).toBeLessThanOrEqual(READ_CALL_BYTES);
    }),
    { numRuns: 40 },
  );
  expect(readBatch(proj, ['prop/none.txt']).isError).toBe(true);
}

function reqToolfit004P2(): void {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 120_000 }), fc.constantFrom('x', 'line\n', 'é'), (n, unit) => {
      const input = unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
      const out = fitResult({ content: [{ type: 'text', text: input }] }).content[0]!.text;
      expect(out.length).toBeLessThanOrEqual(36_200);
      if (input.length <= 36_000) expect(out).toBe(input);
      else expect(out.startsWith(input.slice(0, 6_000)) && out.endsWith(input.slice(-30_000))).toBe(true);
    }),
    { numRuns: 200 },
  );
}

// ----------------------------------------------------------------- REQ-TOOLFIT-005

function reqToolfit005A1(): void {
  const expected: Array<[string, string]> = [
    ['ls -la', 'specship_files'], ['dir', 'specship_files'], ['cat src/a.ts', 'specship_read'], ['Get-Content src\\a.ts', 'specship_read'],
    ['tail -n 5 a.log', 'specship_read'], ['grep -rn foo src', 'specship_god_git_raw'], ['Select-String foo a.ts', 'specship_god_git_raw'],
    ['lsof -i', 'specship_god_port_info'],
  ];
  const toml = renderGeminiPolicyToml();
  for (const [cmd, tool] of expected) {
    const r = redirectFor(cmd);
    expect(r?.tool, cmd).toBe(tool);
    expect(denyMessageFor(r!)).toContain(tool);
    expect(toml).toContain(JSON.stringify(denyMessageFor(r!)));
  }
  expect(redirectFor('catalog')).toBeNull();
  const served = new Set(tools.map((t) => t.name));
  for (const [, tool] of expected) expect(served.has(tool), tool).toBe(true);
}

function reqToolfit005A2(): void {
  const ledger = decideShell('npx specship properties ledger REQ-T-001 --write');
  expect(ledger.allow).toBe(false);
  if (!ledger.allow) expect(ledger.reason).toContain('specship_cli_run {command: "properties", args: ["ledger", "REQ-T-001", "--write"]}');
  const lint = decideShell('npx --no-install specship lint specs');
  expect(lint.allow).toBe(false);
  if (!lint.allow) expect(lint.reason).toContain('specship_lint');
  // The approval guard holds through npx as well.
  const approve = decideShell('npx specship approve --spec REQ-T-001');
  expect(approve.allow).toBe(false);
  if (!approve.allow) expect(approve.rule).toBe('G8');
  expect(decideShell('l').allow).toBe(true);
  const long = `echo ${'z'.repeat(7995)}`;
  expect(long.length).toBe(8000);
  expect(decideShell(long).allow).toBe(true);
  expect(redirectFor('l')).toBeNull();
  expect(redirectFor(long)).toBeNull();
}

function reqToolfit005A3(): void {
  const before = process.env.SPECSHIP_MODEL;
  process.env.SPECSHIP_MODEL = 'gemini-2.5-flash';
  try {
    const names = applyLiteTierTrim(tools, proj).map((t) => t.name);
    expect(names).toContain('specship_files');
    expect(names).not.toContain('specship_callers');
  } finally {
    if (before === undefined) delete process.env.SPECSHIP_MODEL;
    else process.env.SPECSHIP_MODEL = before;
  }
  for (const text of [SERVER_INSTRUCTIONS, LITE_SERVER_INSTRUCTIONS]) expect(text).toContain('call the tool again');
}

// ----------------------------------------------------------------- REQ-TOOLFIT-006

function reqToolfit006A1(): void {
  const file = path.join(base, 'policy-a', 'specship.toml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const header = renderGeminiPolicyToml().split('\n')[0]!;
  fs.writeFileSync(file, `${header}\n[[rule]]\nmcpName = "specship"\ntoolName = ["specship_old"]\ndecision = "allow"\npriority = 100\n`);
  expect(refreshGeminiPolicy(file)).toBe('updated');
  expect(fs.readFileSync(file, 'utf-8')).toBe(renderGeminiPolicyToml());
  expect(refreshGeminiPolicy(file)).toBe('unchanged');
}

function reqToolfit006A2(): void {
  const dir = path.join(base, 'policy-b');
  fs.mkdirSync(dir, { recursive: true });
  const absent = path.join(dir, 'specship.toml');
  expect(refreshGeminiPolicy(absent)).toBe('absent');
  expect(fs.readdirSync(dir).length).toBe(0);
  const own = path.join(dir, 'own.toml');
  fs.writeFileSync(own, '# mine\n[[rule]]\ntoolName = "x"\n');
  expect(refreshGeminiPolicy(own)).toBe('kept');
  expect(fs.readFileSync(own, 'utf-8')).toBe('# mine\n[[rule]]\ntoolName = "x"\n');
  const folder = path.join(dir, 'folder.toml');
  fs.mkdirSync(folder);
  expect(() => refreshGeminiPolicy(folder)).not.toThrow();
  expect(refreshGeminiPolicy(folder)).toBe('failed');
}

// ----------------------------------------------------------------- REQ-TOOLFIT-007

const NAMED_BY_COMMANDS = [
  'specship_read', 'specship_edit', 'specship_steps', 'specship_lint', 'specship_start', 'specship_ready', 'specship_postcheck',
  'specship_cli_run', 'specship_help', 'specship_work', 'specship_sync', 'specship_files',
];

async function reqToolfit007A1(): Promise<void> {
  const { default: SpecShip } = await import('../src');
  const small = path.join(base, 'small');
  fs.mkdirSync(path.join(small, 'src'), { recursive: true });
  fs.writeFileSync(path.join(small, 'src/a.ts'), 'export function a() { return 1; }\n');
  const cg = await SpecShip.init(small);
  const before = process.env.SPECSHIP_MODEL;
  try {
    await cg.indexAll();
    for (const t of NAMED_BY_COMMANDS) expect(ALWAYS_LISTED_TOOLS.has(t), t).toBe(true);
    for (const model of [undefined, 'gemini-2.5-flash']) {
      if (model) process.env.SPECSHIP_MODEL = model; else delete process.env.SPECSHIP_MODEL;
      const listed = new ToolHandler(cg).getTools().map((t) => t.name);
      for (const t of NAMED_BY_COMMANDS) expect(listed, `${t} (${model ?? 'default'})`).toContain(t);
      for (const t of ['specship_callers', 'specship_callees', 'specship_impact', 'specship_health']) expect(listed, t).not.toContain(t);
    }
  } finally {
    if (before === undefined) delete process.env.SPECSHIP_MODEL;
    else process.env.SPECSHIP_MODEL = before;
    cg.close();
  }
}

// ----------------------------------------------------------------- REQ-TOOLFIT-008

function reqToolfit008A1(): void {
  const db = path.join(proj, '.specship', 'specship.db');
  expect(fs.existsSync(db)).toBe(true);
  const payload = JSON.stringify({ session_id: 's', cwd: proj, hook_event_name: 'SessionStart' });
  const run = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: proj, input: payload, encoding: 'utf-8', env: { ...process.env, NO_COLOR: '1' } });
  const sheet = run(['cheatsheet']);
  expect(sheet.status, sheet.stderr).toBe(0);
  expect(fs.existsSync(db)).toBe(true);
  const sync = run(['sync', '--quiet', '--drift-summary']);
  expect(sync.status, `${sync.stdout}${sync.stderr}`).toBe(0);
  expect(fs.existsSync(db)).toBe(true);
  const status = run(['status', '--json']);
  expect(`${status.stdout}${status.stderr}`).not.toMatch(/not initialized/i);
  const files = /"fileCount":\s*(\d+)|"files":\s*(\d+)/.exec(status.stdout);
  if (files) expect(Number(files[1] ?? files[2])).toBeGreaterThanOrEqual(1);
}

function reqToolfit008A2(): void {
  const foreign = path.join(base, 'x.db');
  fs.writeFileSync(foreign, 'not a db\n');
  expect(fs.statSync(foreign).size).toBe(9);
  expect(() => DatabaseConnection.initialize(foreign)).toThrow();
  expect(fs.readFileSync(foreign, 'utf-8')).toBe('not a db\n');
  const copy = path.join(base, 'copy.db');
  fs.copyFileSync(path.join(proj, '.specship', 'specship.db'), copy);
  const before = fs.readFileSync(copy);
  expect(() => DatabaseConnection.initialize(copy)).toThrow(/schema_versions/);
  expect(fs.existsSync(copy)).toBe(true);
  expect(fs.readFileSync(copy).equals(before)).toBe(true);
}

// ----------------------------------------------------------------- REQ-TOOLFIT-009

function reqToolfit009A1(): void {
  const listed = getStaticTools(null);
  const size = (list: typeof listed): number => list.reduce((n, t) => n + JSON.stringify(t).length, 0);
  expect(listed.length).toBeGreaterThanOrEqual(72);
  expect(size(listed)).toBeLessThanOrEqual(57_000);
  expect(size(listed.filter((t) => t.name.includes('_god_')))).toBeLessThanOrEqual(35_000);
  const names = new Set(listed.map((t) => t.name));
  for (const r of SHELL_REDIRECTS) expect(names.has(r.tool), r.tool).toBe(true);
  // A long parameter description belongs to one tool; the short shared ones may repeat.
  const users = new Map<string, Set<string>>();
  const walk = (tool: string, o: unknown, top: boolean): void => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (k === 'description' && typeof v === 'string' && !top) {
        if (v.length > 120) users.set(v, (users.get(v) ?? new Set()).add(tool));
      } else walk(tool, v, false);
    }
  };
  for (const t of listed) walk(t.name, t.inputSchema, false);
  for (const [text, tools] of users) expect(tools.size, text.slice(0, 60)).toBe(1);
}

// ----------------------------------------------------------------- REQ-TOOLFIT-010

function reqToolfit010A1(): void {
  const standard = serverInstructionsFor('standard', {});
  expect(standard).toBe(STANDARD_SERVER_INSTRUCTIONS);
  expect(standard.length).toBeLessThanOrEqual(7_000);
  expect(standard).toContain('specship_impact');
  expect(standard).toContain('specship_god_git_smart_commit');
  expect(standard).not.toMatch(/jira/i);
  expect(serverInstructionsFor('standard', { SPECSHIP_INTEGRATIONS: 'jira' })).toBe(SERVER_INSTRUCTIONS);
  const other = Array.from({ length: 20 }, (_, i) => `conflu${String(i).padStart(3, '0')}`).join(',');
  expect(serverInstructionsFor('standard', { SPECSHIP_INTEGRATIONS: other.padEnd(200, 'x') })).toBe(STANDARD_SERVER_INSTRUCTIONS);
  expect(serverInstructionsFor('lite', {})).toBe(LITE_SERVER_INSTRUCTIONS);
  expect(serverInstructionsFor('full', {})).toBe(SERVER_INSTRUCTIONS);
  // "nano" is not a tier: an unknown model name resolves to full, never compact blind.
  expect(modelTier('nano')).toBe('full');
  expect(serverInstructionsFor(modelTier('nano'), {})).toBe(SERVER_INSTRUCTIONS);
}

function reqToolfit010A2(): void {
  const keys = ['SPECSHIP_HOST', 'GEMINI_MODEL', 'SPECSHIP_COMPACT', 'SPECSHIP_MODEL', 'SPECSHIP_INTEGRATIONS'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    process.env.SPECSHIP_HOST = 'gemini';
    expect(resolveServerInstructions(proj)).toBe(STANDARD_SERVER_INSTRUCTIONS);
    process.env.GEMINI_MODEL = 'gemini-2.5-pro';
    expect(resolveServerInstructions(proj)).toBe(SERVER_INSTRUCTIONS);
    delete process.env.GEMINI_MODEL;
    process.env.SPECSHIP_COMPACT = '0';
    expect(resolveServerInstructions(proj)).toBe(SERVER_INSTRUCTIONS);
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

// ----------------------------------------------------------------- REQ-TOOLFIT-011

/** A small indexed project with docs and data beside its one code file. */
async function oneCallProject(name: string, extra: (dir: string) => void = () => {}): Promise<{ dir: string; ask: (tool: string, args?: Record<string, unknown>) => Promise<Called>; close: () => void }> {
  const { default: SpecShip } = await import('../src');
  const dir = path.join(base, name);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'notes'));
  fs.writeFileSync(path.join(dir, 'src/a.ts'), 'export function alpha() { return 1; }\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n\nA zebra lives here.\n');
  fs.writeFileSync(path.join(dir, 'notes/plan.txt'), 'Zebra first\nthen the rest\n');
  fs.writeFileSync(path.join(dir, 'data.json'), '{"k": 1}\n');
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"demo"}\n');
  extra(dir);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  const cg = await SpecShip.init(dir);
  await cg.indexAll();
  const handler = new ToolHandler(cg);
  const ask = async (tool: string, args: Record<string, unknown> = {}): Promise<Called> => {
    const res = await handler.execute(tool, args);
    const parts = res.content.map((c) => c.text);
    return { text: parts.join('\n'), parts, isError: res.isError === true };
  };
  return { dir, ask, close: () => cg.close() };
}

async function reqToolfit011A1(): Promise<void> {
  const p = await oneCallProject('one-a');
  try {
    const both = await p.ask('specship_explore', { query: 'notes/plan.txt data.json' });
    expect(both.isError, both.text).toBe(false);
    expect(both.text).toContain('1\tZebra first');
    expect(both.text).toContain('2\tthen the rest');
    expect(both.text).toContain('1\t{"k": 1}');
    const byName = await p.ask('specship_explore', { query: 'plan.txt' });
    expect(byName.text).toContain('=== notes/plan.txt (2 lines) ===');
  } finally {
    p.close();
  }
}

async function reqToolfit011A2(): Promise<void> {
  const p = await oneCallProject('one-b', (dir) => {
    fs.writeFileSync(path.join(dir, 'huge.txt'), `zebra\n${'x'.repeat(1_048_571)}`);
    fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.concat([Buffer.from('zebra'), Buffer.from([0, 1, 2])]));
  });
  try {
    expect(fs.statSync(path.join(p.dir, 'huge.txt')).size).toBe(1_048_577);
    const r = await p.ask('specship_explore', { query: 'where is zebra used' });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('README.md:3: A zebra lives here.');
    expect(r.text).toContain('notes/plan.txt:1: Zebra first');
    expect(r.text).toContain('2 line(s) in 2 file(s)');
    expect(r.text).not.toContain('huge.txt');
    expect(r.text).not.toContain('bin.dat');
    fs.writeFileSync(path.join(p.dir, 'many.txt'), Array.from({ length: 100 }, (_, i) => `okapi ${i}`).join('\n'));
    const many = await p.ask('specship_explore', { query: 'okapi' });
    expect(many.text.split('\n').filter((l) => l.startsWith('many.txt:')).length).toBe(60);
    expect(many.text).toContain('100 line(s) in 1 file(s)');
    expect(searchWords('one1 two2 three3 four4 five5 six6 seven7 eight8 nine9').length).toBe(8);
  } finally {
    p.close();
  }
}

async function reqToolfit011A3(): Promise<void> {
  const p = await oneCallProject('one-c');
  try {
    expect(searchWords('q')).toEqual([]);
    for (const query of ['q', 'q'.repeat(2000)]) {
      const none = await p.ask('specship_explore', { query });
      expect(none.isError).toBe(false);
      expect(none.text).toContain('No relevant code found');
    }
    const listed = await p.ask('specship_files', {});
    for (const f of ['a.ts', 'README.md', 'package.json']) expect(listed.text, f).toContain(f);
    fs.mkdirSync(path.join(p.dir, 'bulk'));
    for (let i = 0; i < 250; i++) fs.writeFileSync(path.join(p.dir, 'bulk', `f${String(i).padStart(3, '0')}.txt`), 'x\n');
    const bulk = await p.ask('specship_files', { path: 'bulk' });
    expect(bulk.text.split('\n').filter((l) => /^bulk\/f\d{3}\.txt$/.test(l)).length).toBe(200);
    expect(bulk.text).toContain('and 50 more');
  } finally {
    p.close();
  }
}

async function reqToolfit011A4(): Promise<void> {
  const p = await oneCallProject('one-d');
  try {
    execFileSync('git', ['add', 'README.md'], { cwd: p.dir });
    const r = await p.ask('specship_god_git_commit', { message: 'docs: say where the zebra lives' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('specship_god_git_branch {action: "create"');
  } finally {
    p.close();
  }
  for (const text of [SERVER_INSTRUCTIONS, STANDARD_SERVER_INSTRUCTIONS]) {
    for (const rule of ['ONE `specship_read`', 'ONE `specship_explore`', 'ONE `specship_files`', 'ONE `specship_god_git_smart_commit']) expect(text).toContain(rule);
  }
}

function reqToolfit011P1(): void {
  const dir = path.join(base, 'one-prop');
  fs.mkdirSync(dir, { recursive: true });
  const word = fc.stringMatching(/^[a-z]{3,12}$/);
  const fileLines = fc.array(fc.boolean(), { maxLength: 120 });
  fc.assert(
    fc.property(word, fc.array(fileLines, { maxLength: 6 }), (w, files) => {
      const names: string[] = [];
      let expected = 0;
      files.forEach((flags, i) => {
        const name = `p${i}.txt`;
        names.push(name);
        expected += flags.filter(Boolean).length;
        fs.writeFileSync(path.join(dir, name), flags.map((hit, n) => (hit ? `${n} has ${w.toUpperCase()} in it` : `${n} 000`)).join('\n'));
      });
      const r = searchText(dir, [w], names, {});
      expect(r.total).toBe(expected);
      expect(r.matches.length).toBe(Math.min(60, expected));
      for (const m of r.matches) expect(m.text.toLowerCase()).toContain(w);
    }),
    { numRuns: 60 },
  );
}

describe.skipIf(!BUILT)('a tool accepts the argument names a model sends (REQ-TOOLFIT-001)', () => {
  it('REQ-TOOLFIT-001.A1 REQ-TOOLFIT-001.E1: an alias becomes the schema name, which wins when both are given', reqToolfit001A1);
  it('REQ-TOOLFIT-001.A2 REQ-TOOLFIT-001.E2: specship_read takes paths, path and files', reqToolfit001A2, T);
  it('REQ-TOOLFIT-001.A3 REQ-TOOLFIT-001.E3 REQ-TOOLFIT-001.E4: the runner takes three call shapes, and help', reqToolfit001A3, T);
  it('REQ-TOOLFIT-001.A4 REQ-TOOLFIT-001.E5: a call with no command is refused with an example', reqToolfit001A4, T);
  it('REQ-TOOLFIT-001.A5 REQ-TOOLFIT-001.E6: specship_edit takes one edit at the top level and the names models send', reqToolfit001A5, T);
  it('REQ-TOOLFIT-001.P1: normalising is idempotent and keeps what the schema names hold', reqToolfit001P1);
});

describe.skipIf(!BUILT)('a project path is compared by the folder it names (REQ-TOOLFIT-002)', () => {
  it('REQ-TOOLFIT-002.A1 REQ-TOOLFIT-002.E1: a link to the project and "." are accepted', reqToolfit002A1, T);
  it('REQ-TOOLFIT-002.A2 REQ-TOOLFIT-002.E2: a folder beside the project is refused', reqToolfit002A2, T);
});

describe.skipIf(!BUILT)('a report with findings is a result, and results are compact (REQ-TOOLFIT-003)', () => {
  it('REQ-TOOLFIT-003.A1 REQ-TOOLFIT-003.E1 REQ-TOOLFIT-003.E2: lint findings are not a failed call', reqToolfit003A1, T);
  it('REQ-TOOLFIT-003.A2 REQ-TOOLFIT-003.E3: ready answers READY=no as a result', reqToolfit003A2, T);
  it('REQ-TOOLFIT-003.A3 REQ-TOOLFIT-003.E4: help is one line per command and fits', reqToolfit003A3, T);
  it('REQ-TOOLFIT-003.A4 REQ-TOOLFIT-003.E5: a created file is reported in one line', reqToolfit003A4, T);
});

describe.skipIf(!BUILT)('a result fits what the host shows whole (REQ-TOOLFIT-004)', () => {
  it('REQ-TOOLFIT-004.A1 REQ-TOOLFIT-004.E1 REQ-TOOLFIT-004.E6: one part per file, within the call size', reqToolfit004A1);
  it('REQ-TOOLFIT-004.A2 REQ-TOOLFIT-004.E2 REQ-TOOLFIT-004.E3: a large file reads on, every line once', reqToolfit004A2);
  it('REQ-TOOLFIT-004.A3 REQ-TOOLFIT-004.E4: a lone large part goes out as two', reqToolfit004A3);
  it('REQ-TOOLFIT-004.A4 REQ-TOOLFIT-004.E5 REQ-TOOLFIT-004.E6: a long result keeps its end; nothing read is an error', reqToolfit004A4);
  it('REQ-TOOLFIT-004.P1: following the read-on calls yields each line once', reqToolfit004P1, T);
  it('REQ-TOOLFIT-004.P2: a shaped result is bounded and unchanged when it fits', reqToolfit004P2);
});

describe.skipIf(!BUILT)('file commands in the shell are answered with the tool (REQ-TOOLFIT-005)', () => {
  it('REQ-TOOLFIT-005.A1 REQ-TOOLFIT-005.E1: ls, cat, grep and their Windows forms name a tool', reqToolfit005A1);
  it('REQ-TOOLFIT-005.A2 REQ-TOOLFIT-005.E2: npx specship is decided as specship', reqToolfit005A2);
  it('REQ-TOOLFIT-005.A3 REQ-TOOLFIT-005.E3: a small model is shown specship_files; the instructions say call again', reqToolfit005A3);
});

describe.skipIf(!BUILT)('the installed policy follows the installed version (REQ-TOOLFIT-006)', () => {
  it('REQ-TOOLFIT-006.A1 REQ-TOOLFIT-006.E1: an old policy SpecShip wrote is rewritten once', reqToolfit006A1);
  it('REQ-TOOLFIT-006.A2 REQ-TOOLFIT-006.E2 REQ-TOOLFIT-006.E3: absent, foreign and unreadable files are left', reqToolfit006A2);
});

describe.skipIf(!BUILT)('the tools the commands name are listed in every project (REQ-TOOLFIT-007)', () => {
  it('REQ-TOOLFIT-007.A1 REQ-TOOLFIT-007.E1 REQ-TOOLFIT-007.E2: a one-file project lists all twelve', reqToolfit007A1, T);
});

describe.skipIf(!BUILT)('starting a session keeps the index (REQ-TOOLFIT-008)', () => {
  it('REQ-TOOLFIT-008.A1 REQ-TOOLFIT-008.E1: the cheat-sheet hook leaves the index and the sync hook succeeds', reqToolfit008A1, T);
  it('REQ-TOOLFIT-008.A2 REQ-TOOLFIT-008.E2 REQ-TOOLFIT-008.E3: initializing over an existing file never deletes it', reqToolfit008A2);
});

describe.skipIf(!BUILT)('tool definitions say a thing once and every tool stays listed (REQ-TOOLFIT-009)', () => {
  it('REQ-TOOLFIT-009.A1 REQ-TOOLFIT-009.E1 REQ-TOOLFIT-009.E2: the totals hold and no tool is gone', reqToolfit009A1);
});

describe.skipIf(!BUILT)('a standard-tier session receives the compact instructions (REQ-TOOLFIT-010)', () => {
  it('REQ-TOOLFIT-010.A1 REQ-TOOLFIT-010.E1 REQ-TOOLFIT-010.E2: each tier gets its text, and JIRA keeps the full one', reqToolfit010A1);
  it('REQ-TOOLFIT-010.A2 REQ-TOOLFIT-010.E3: a Gemini session that names no model gets the standard text', reqToolfit010A2);
});

describe.skipIf(!BUILT)('one request is answerable with one call (REQ-TOOLFIT-011)', () => {
  it('REQ-TOOLFIT-011.A1 REQ-TOOLFIT-011.E1: explore returns the files a request names', reqToolfit011A1, T);
  it('REQ-TOOLFIT-011.A2 REQ-TOOLFIT-011.E2 REQ-TOOLFIT-011.E3: explore falls back to a text search', reqToolfit011A2, T);
  it('REQ-TOOLFIT-011.A3 REQ-TOOLFIT-011.E4 REQ-TOOLFIT-011.E5: nothing found says so; the file list holds every file', reqToolfit011A3, T);
  it('REQ-TOOLFIT-011.A4 REQ-TOOLFIT-011.E6: a protected-branch refusal names the next call; the instructions hold the rules', reqToolfit011A4, T);
  it('REQ-TOOLFIT-011.P1: the text search returns only matching lines, at most sixty, and counts them all', reqToolfit011P1);
});
