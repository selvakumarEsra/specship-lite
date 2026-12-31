/**
 * BATCH-DOC: one approval covers a whole visible batch.
 *
 * A temporary git project with a real work.json; the tools are called through
 * ToolHandler, the redirect through the guard hook's decision on
 * Gemini-shaped calls, and the report on the recorded Gemini fixture.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolHandler } from '../src/mcp/tools';
import { decideToolCall } from '../src/guard/hook';
import { GEMINI_CLI_TRAITS } from '../src/activation/hook-output';
import { getGeminiRetrievalBlock } from '../src/installer/instructions-template';
import { renderServerInstructions } from '../src/mcp/server-instructions';
import { promptReport } from '../src/analytics/prompt-report';
import { READ_MAX_BYTES } from '../src/mcp/batch-tools';

const FIXTURE = path.join(__dirname, 'fixtures', 'devportal', 'gemini-0.74.1-session.jsonl');
const ROOT = path.join(__dirname, '..');

let base: string;
let repo: string;
let home: string;
let origCwd: string;
const origEnv = { ...process.env };

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'batch-')));
  repo = path.join(base, 'repo');
  home = path.join(base, 'home');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'specs'), { recursive: true });
  fs.mkdirSync(path.join(repo, '.specship'), { recursive: true });
  // A SpecShip MCP server is registered for the host, so the redirect is live.
  fs.mkdirSync(path.join(home, path.dirname(GEMINI_CLI_TRAITS.userConfigFile)), { recursive: true });
  fs.writeFileSync(path.join(home, GEMINI_CLI_TRAITS.userConfigFile), JSON.stringify({ mcpServers: { specship: { command: 'specship' } } }));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  fs.writeFileSync(path.join(base, 'user.npmrc'), '');
  process.env.npm_config_userconfig = path.join(base, 'user.npmrc');
  process.env.SPECSHIP_TELEMETRY_CONFIG = path.join(home, '.specship', 'telemetry.json');
  process.env.SPECSHIP_NO_TOOL_CAPTURE = '1';
  origCwd = process.cwd();
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(origCwd);
  process.env = { ...origEnv };
  fs.rmSync(base, { recursive: true, force: true });
});

const write = (rel: string, body: string): void => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), body);
};
const read = (rel: string): string => fs.readFileSync(path.join(repo, rel), 'utf-8');
const lines = (n: number, tag = 'line'): string => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join('\n') + '\n';

function setState(state: string, extra: Record<string, unknown> = {}): void {
  write('.specship/session/work.json', JSON.stringify({ state, requirement: 'REQ-X-001', approvals: [], planFiles: [], scopeExpansion: [], bypasses: [], history: [], ...extra }));
}

async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const r = await new ToolHandler(null).execute(name, args);
  return { text: r.content.map((c) => c.text).join('\n'), isError: r.isError === true };
}

// ---------------------------------------------------------------- REQ-BATCH-001

async function reqBatch001A1(): Promise<void> {
  write('src/a.ts', lines(50, 'a'));
  write('src/b.ts', lines(1200, 'b'));
  write('src/c.ts', lines(2500, 'c'));
  const r = await call('specship_read', { files: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }, { path: 'src/c.ts' }] });
  expect(r.isError).toBe(false);
  expect(r.text).toContain('=== src/a.ts (50 lines) ===');
  expect(r.text).toContain('=== src/b.ts (1200 lines) ===');
  expect(r.text).toMatch(/^1200\tb 1200$/m);
  expect(r.text).toContain('=== src/c.ts (lines 1–2000 of 2500) ===');
  expect(r.text).toMatch(/^2000\tc 2000$/m);
  expect(r.text).not.toMatch(/\tc 2001$/m);
  expect(r.text).toContain('specship_read {"files":[{"path":"src/c.ts","start_line":2001}]}');
  // Order follows the request.
  expect(r.text.indexOf('src/a.ts')).toBeLessThan(r.text.indexOf('src/b.ts'));
  const rest = await call('specship_read', { files: [{ path: 'src/c.ts', start_line: 2001 }] });
  expect(rest.text).toContain('lines 2001–2500 of 2500');
}

async function reqBatch001A2(): Promise<void> {
  for (let i = 0; i < 31; i++) write(`src/f${i}.ts`, 'x\n');
  const r = await call('specship_read', { files: Array.from({ length: 31 }, (_, i) => ({ path: `src/f${i}.ts` })) });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/at most 30 files/);
  expect(r.text).not.toContain('===');
}

async function reqBatch001A3(): Promise<void> {
  const big = 'y'.repeat(90) + '\n';
  const files = Array.from({ length: 8 }, (_, i) => `src/big${i}.ts`);
  for (const f of files) write(f, big.repeat(700)); // ~64 KB each, ~510 KB in all
  const r = await call('specship_read', { files: files.map((p) => ({ path: p })) });
  expect(READ_MAX_BYTES).toBe(56 * 1024);
  expect(Buffer.byteLength(r.text, 'utf-8')).toBeLessThanOrEqual(READ_MAX_BYTES);
  expect(r.text).toMatch(/=== src\/big0\.ts \(lines 1–\d+ of 700\) ===/);
  const next = /^specship_read (\{.*\})$/m.exec(r.text);
  expect(next).not.toBeNull();
  const rest = (JSON.parse(next![1]!) as { files: Array<{ path: string; start_line?: number }> }).files;
  expect(rest.map((f) => f.path)).toEqual(files);
  expect(rest[0]!.start_line).toBeGreaterThan(1);
  for (const f of rest.slice(1)) expect(f.start_line).toBeUndefined();
}

async function reqBatch001A4(): Promise<void> {
  write('src/ok.ts', 'fine\n');
  write('src/bin.dat', 'ab\u0000cd');
  fs.writeFileSync(path.join(base, 'outside.txt'), 'secret');
  const r = await call('specship_read', {
    files: [{ path: '../outside.txt' }, { path: '~/.specship/jira.json' }, { path: path.join(os.homedir(), '.specship', 'jira.json') }, { path: 'src/missing.ts' }, { path: 'src/bin.dat' }, { path: 'src/ok.ts' }],
  });
  expect(r.isError).toBe(false);
  expect(r.text).toContain('=== src/ok.ts (1 lines) ===');
  expect(r.text).toMatch(/\.\.\/outside\.txt: refused — outside the project/);
  expect(r.text).not.toContain('secret');
  expect(r.text).toMatch(/jira\.json: refused/);
  expect(r.text).toMatch(/src\/missing\.ts: unreadable — no such file/);
  expect(r.text).toMatch(/src\/bin\.dat: unreadable — a binary file/);
}

// ---------------------------------------------------------------- REQ-BATCH-002

async function reqBatch002A1(): Promise<void> {
  setState('building', { planFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts'] });
  write('src/a.ts', 'const one = 1;\nconst two = 2;\n');
  write('src/b.ts', 'export const b = "old";\n');
  const r = await call('specship_edit', {
    edits: [
      { path: 'src/a.ts', old_string: 'const one = 1;', new_string: 'const one = 11;' },
      { path: 'src/b.ts', old_string: '"old"', new_string: '"new"' },
      { path: 'src/a.ts', old_string: 'const one = 11;', new_string: 'const one = 111;' },
      { path: 'src/c.ts', content: 'export const c = 3;\n' },
    ],
  });
  expect(r.isError, r.text).toBe(false);
  expect(read('src/a.ts')).toBe('const one = 111;\nconst two = 2;\n');
  expect(read('src/b.ts')).toBe('export const b = "new";\n');
  expect(read('src/c.ts')).toBe('export const c = 3;\n');
  expect(r.text).toContain('wrote 3 file(s)');
  expect(r.text).toContain('+++ b/src/a.ts');
  expect(r.text).toContain('+++ b/src/b.ts');
  expect(r.text).toContain('--- /dev/null\n+++ b/src/c.ts');
}

async function reqBatch002A2(): Promise<void> {
  setState('building', { planFiles: ['src/a.ts', 'src/b.ts'] });
  write('src/a.ts', 'A\n');
  write('src/b.ts', 'B\n');
  const before = [read('src/a.ts'), read('src/b.ts')];
  const r = await call('specship_edit', {
    edits: [
      { path: 'src/a.ts', old_string: 'A', new_string: 'A2' },
      { path: 'src/b.ts', old_string: 'B', new_string: 'B2' },
      { path: 'src/a.ts', old_string: 'NOPE', new_string: 'x' },
      { path: 'src/new.ts', content: 'n\n' },
    ],
  });
  expect(r.isError).toBe(true);
  expect(r.text).toContain('edit 3 (src/a.ts): old_string not found');
  expect(r.text).toContain('wrote nothing');
  expect([read('src/a.ts'), read('src/b.ts')]).toEqual(before);
  expect(fs.existsSync(path.join(repo, 'src/new.ts'))).toBe(false);
}

async function reqBatch002A3(): Promise<void> {
  setState('building', { planFiles: ['src/a.ts'] });
  write('src/a.ts', 'x = 1;\nx = 1;\n');
  const r = await call('specship_edit', { edits: [{ path: 'src/a.ts', old_string: 'x = 1;', new_string: 'x = 2;' }] });
  expect(r.isError).toBe(true);
  expect(r.text).toContain('occurs 2 times');
  const all = await call('specship_edit', { edits: [{ path: 'src/a.ts', old_string: 'x = 1;', new_string: 'x = 2;', replace_all: true }] });
  expect(all.isError).toBe(false);
  expect(read('src/a.ts')).toBe('x = 2;\nx = 2;\n');
}

async function reqBatch002A4(): Promise<void> {
  setState('idle');
  write('src/a.ts', 'A\n');
  const r = await call('specship_edit', { edits: [{ path: 'specs/x.md', content: '# x\n' }, { path: 'src/a.ts', old_string: 'A', new_string: 'B' }] });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/edit 2 \(src\/a\.ts\): SpecShip guard G2/);
  expect(fs.existsSync(path.join(repo, 'specs/x.md'))).toBe(false);
  const g7 = await call('specship_edit', { edits: [{ path: 'specship.config.json', content: '{}' }] });
  expect(g7.text).toMatch(/SpecShip guard G7/);
  expect(fs.existsSync(path.join(repo, 'specship.config.json'))).toBe(false);
  const out = await call('specship_edit', { edits: [{ path: '../evil.txt', content: 'x' }] });
  expect(out.text).toMatch(/outside the project/);
  expect(fs.existsSync(path.join(base, 'evil.txt'))).toBe(false);
}

async function reqBatch002A5(): Promise<void> {
  setState('building', { planFiles: ['src/a.ts'] });
  write('src/a.ts', 'A\n');
  const r = await call('specship_edit', { edits: [{ path: 'src/a.ts', content: 'A2\n' }, { path: 'src/z.ts', content: 'Z\n' }] });
  expect(r.isError, r.text).toBe(false);
  const work = JSON.parse(read('.specship/session/work.json'));
  expect(work.scopeExpansion).toEqual(['src/z.ts']);
}

async function reqBatch002A6(): Promise<void> {
  if (process.platform === 'win32' || process.getuid?.() === 0) return; // read-only files do not stop root
  setState('building', { planFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts'] });
  write('src/a.ts', 'A\n');
  write('src/b.ts', 'B\n');
  write('src/c.ts', 'C\n');
  fs.chmodSync(path.join(repo, 'src/b.ts'), 0o444);
  try {
    const r = await call('specship_edit', { edits: [{ path: 'src/a.ts', content: 'A2\n' }, { path: 'src/b.ts', content: 'B2\n' }, { path: 'src/c.ts', content: 'C2\n' }] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/failed writing src\/b\.ts/);
    expect(r.text).toMatch(/restored/);
    expect(read('src/a.ts')).toBe('A\n');
    expect(read('src/c.ts')).toBe('C\n');
  } finally {
    fs.chmodSync(path.join(repo, 'src/b.ts'), 0o644);
  }
}

// ---------------------------------------------------------------- REQ-BATCH-003

function testProject(): void {
  setState('building', { planFiles: ['src/a.js'] });
  write('package.json', JSON.stringify({ name: 'p', version: '1.0.0', scripts: { test: 'node check.js' } }));
  write('check.js', "const v = require('./src/a.js'); if (v !== 2) { console.log('want 2, got ' + v); process.exit(1); } console.log('ok ' + v);\n");
  write('src/a.js', 'module.exports = 1;\n');
}

async function reqBatch003A1(): Promise<void> {
  testProject();
  const r = await call('specship_steps', {
    steps: [
      { tool: 'specship_edit', args: { edits: [{ path: 'src/a.js', old_string: '= 1', new_string: '= 2' }] } },
      { tool: 'specship_god_npm_run', args: { script: 'test' } },
      { tool: 'specship_god_git_status', args: {} },
    ],
  });
  expect(r.isError, r.text).toBe(false);
  const outcomes = [...r.text.matchAll(/--- step (\d) (\S+): (\w+)/g)].map((m) => [m[1], m[2], m[3]]);
  expect(outcomes).toEqual([
    ['1', 'specship_edit', 'ok'],
    ['2', 'specship_god_npm_run', 'ok'],
    ['3', 'specship_god_git_status', 'ok'],
  ]);
  expect(r.text).toContain('ok 2');
}

async function reqBatch003A2(): Promise<void> {
  testProject(); // a.js is 1, so the test fails
  const steps = [
    { tool: 'specship_god_git_status', args: {} },
    { tool: 'specship_god_npm_run', args: { script: 'test' } },
    { tool: 'specship_god_git_status', args: {} },
  ];
  const stop = await call('specship_steps', { steps });
  expect(stop.isError).toBe(true);
  expect(stop.text).toMatch(/--- step 2 specship_god_npm_run: failed/);
  expect(stop.text).toMatch(/--- step 3 specship_god_git_status: skipped/);
  const all = await call('specship_steps', { steps, continue_on_failure: true });
  expect(all.text).toMatch(/--- step 3 specship_god_git_status: ok/);
}

async function reqBatch003A3(): Promise<void> {
  testProject();
  const r = await call('specship_steps', {
    steps: [
      { tool: 'specship_cli_run', args: { command: 'approve' } },
      { tool: 'specship_god_git_raw', args: { args: ['push', 'origin', 'main'] } },
    ],
    continue_on_failure: true,
  });
  expect(r.text).toMatch(/--- step 1 specship_cli_run: refused/);
  expect(r.text).toMatch(/developer's alone/);
  expect(r.text).toMatch(/--- step 2 specship_god_git_raw: (refused|failed)/);
  expect(r.text).toMatch(/push/i);
  const work = JSON.parse(read('.specship/session/work.json'));
  expect(work.approvals).toEqual([]);
}

async function reqBatch003A4(): Promise<void> {
  testProject();
  for (const tool of ['specship_steps', 'specship_jira_publish', 'specship_nope']) {
    const r = await call('specship_steps', { steps: [{ tool: 'specship_edit', args: { edits: [{ path: 'src/a.js', content: 'module.exports = 9;\n' }] } }, { tool, args: {} }] });
    expect(r.isError, tool).toBe(true);
    expect(r.text, tool).toContain('ran nothing');
    expect(read('src/a.js')).toBe('module.exports = 1;\n');
  }
  const many = Array.from({ length: 16 }, () => ({ tool: 'specship_god_git_status', args: {} }));
  const r = await call('specship_steps', { steps: many });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/at most 15 steps/);
}

// ---------------------------------------------------------------- REQ-BATCH-004

const env = (): NodeJS.ProcessEnv => ({ HOME: home });
const decide = (name: string, input: Record<string, unknown>) => decideToolCall({ name, input }, GEMINI_CLI_TRAITS, repo, env());

function reqBatch004A1(): void {
  write('src/a.ts', 'A\n');
  const d = decide('read_file', { absolute_path: path.join(repo, 'src/a.ts') });
  expect(d.allow).toBe(false);
  expect(d.rule).toBe('BATCH');
  expect(d.reason).toContain('specship_read');
  expect(d.reason).toContain('src/a.ts');
  const many = decide('read_many_files', { paths: ['src/a.ts', 'src/b.ts'] });
  expect(many.allow).toBe(false);
  expect(many.reason).toContain('specship_read');
}

function reqBatch004A2(): void {
  setState('building', { planFiles: ['src/a.ts'] });
  const d = decide('replace', { file_path: path.join(repo, 'src/a.ts'), old_string: 'const unique = 1;', new_string: 'const unique = 2;' });
  expect(d.allow).toBe(false);
  expect(d.rule).toBe('BATCH');
  expect(d.reason).toContain('specship_edit');
  expect(d.reason).toContain('const unique = 1;');
  const w = decide('write_file', { file_path: 'src/new.ts', content: 'x' });
  expect(w.allow).toBe(false);
  expect(w.reason).toContain('specship_edit');
}

function reqBatch004A3(): void {
  fs.writeFileSync(path.join(base, 'outside.txt'), 'x');
  expect(decide('read_file', { absolute_path: path.join(base, 'outside.txt') }).allow).toBe(true);
  setState('idle');
  const d = decide('replace', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' });
  expect(d.allow).toBe(false);
  expect(d.rule).toBe('G2');
}

function reqBatch004A4(): void {
  write('specship.config.json', JSON.stringify({ guard: { batchRedirect: false } }));
  setState('building', { planFiles: ['src/a.ts'] });
  expect(decide('read_file', { absolute_path: path.join(repo, 'src/a.ts') }).allow).toBe(true);
  expect(decide('replace', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }).allow).toBe(true);
  // With no SpecShip MCP server registered for the host, nothing is redirected either.
  fs.rmSync(path.join(repo, 'specship.config.json'));
  expect(decideToolCall({ name: 'read_file', input: { absolute_path: 'src/a.ts' } }, GEMINI_CLI_TRAITS, repo, {}).allow).toBe(true);
}

// ---------------------------------------------------------------- REQ-BATCH-005

function reqBatch005A1(): void {
  const surfaces = {
    'GEMINI.md block': getGeminiRetrievalBlock(),
    'server instructions (full)': renderServerInstructions('full', GEMINI_CLI_TRAITS),
    'server instructions (lite)': renderServerInstructions('lite', GEMINI_CLI_TRAITS),
  };
  for (const [name, text] of Object.entries(surfaces)) {
    expect(text, name).toMatch(/## Fewer approvals/);
    const r = text.indexOf('specship_read');
    const e = text.indexOf('specship_edit');
    const s = text.indexOf('specship_steps');
    expect(r, name).toBeGreaterThan(-1);
    expect(r < e && e < s, `${name}: plan → act → verify`).toBe(true);
  }
}

function reqBatch005A2(): void {
  const cmd = (n: string): string => fs.readFileSync(path.join(ROOT, 'commands', 'specship', `${n}.md`), 'utf-8');
  for (const n of ['spec', 'start', 'check']) {
    const body = cmd(n);
    const allowed = body.match(/^allowed-tools: (.*)$/m)![1]!;
    expect(allowed, n).toContain('mcp__specship__specship_read');
    expect(body, n).toMatch(/Fewer approvals/);
    expect(body, n).not.toMatch(/read (each|one) file (separately|at a time)/i);
  }
  expect(cmd('spec').match(/^allowed-tools: (.*)$/m)![1]).toContain('mcp__specship__specship_edit');
}

// ---------------------------------------------------------------- REQ-BATCH-006

function reqBatch006A1(): void {
  // Independent count from the raw lines: real prompts after the session
  // context, minus the rewound one; tool calls of the turns that remain.
  const raw = fs.readFileSync(FIXTURE, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
  const users: string[] = [];
  const callsByUser = new Map<string, Map<string, string>>();
  let cur: string | null = null;
  for (const m of raw) {
    if (typeof m.$rewindTo === 'string') {
      const at = users.indexOf(m.$rewindTo);
      if (at >= 0) for (const u of users.splice(at)) callsByUser.delete(u);
      cur = users.at(-1) ?? null;
      continue;
    }
    if (m.type === 'user') {
      if (JSON.stringify(m.content).includes('<session_context>')) continue;
      users.push(m.id);
      callsByUser.set(m.id, new Map());
      cur = m.id;
      continue;
    }
    if (m.type === 'gemini' && cur) for (const c of m.toolCalls ?? []) callsByUser.get(cur)!.set(c.id, c.name);
  }
  const byTool: Record<string, number> = {};
  for (const calls of callsByUser.values()) for (const name of calls.values()) {
    const t = String(name).replace(/^mcp_specship_/, '');
    byTool[t] = (byTool[t] ?? 0) + 1;
  }
  const total = Object.values(byTool).reduce((a, b) => a + b, 0);

  const r = promptReport([FIXTURE]);
  expect(r.sessions).toHaveLength(1);
  expect(r.sessions[0]!.turns).toBe(users.length);
  expect(r.sessions[0]!.by_tool).toEqual(byTool);
  expect(r.totals.confirmations).toBe(total);
  expect(r.totals.denied).toBe(0);
}

function reqBatch006A2(): void {
  const at = '2026-12-29T09:00:00.000Z';
  const session = {
    sessionId: 's-batch', startTime: at,
    messages: [
      { id: 'u1', type: 'user', content: [{ text: 'add the refund cap' }], timestamp: at },
      {
        id: 'g1', type: 'gemini', model: 'gemini-3.8-flash', content: 'ok', timestamp: '2026-12-29T09:01:00.000Z', tokens: { input: 1, output: 1, cached: 0 },
        toolCalls: [
          { id: 'c1', name: 'read_file', args: { absolute_path: '/p/src/a.ts' }, status: 'error', result: [{ functionResponse: { id: 'c1', name: 'read_file', response: { error: 'SpecShip: read files with specship_read, every file this step needs in ONE call' } } }] },
          { id: 'c2', name: 'mcp_specship_specship_read', args: { files: Array.from({ length: 6 }, (_, i) => ({ path: `src/f${i}.ts` })) }, status: 'success' },
          { id: 'c3', name: 'mcp_specship_specship_edit', args: { edits: Array.from({ length: 4 }, (_, i) => ({ path: `src/f${i}.ts`, content: 'x' })) }, status: 'success' },
        ],
      },
    ],
  };
  const f = path.join(base, 'session.json');
  fs.writeFileSync(f, JSON.stringify(session));
  const r = promptReport([f]);
  expect(r.totals).toMatchObject({ confirmations: 2, denied: 1, batches: 2, batch_items: 10, items_per_batch: 5 });
}

describe('REQ-BATCH-001: specship_read', () => {
  it('whole files, numbered, cut at 2,000 lines with a pointer (REQ-BATCH-001.A1)', reqBatch001A1);
  it('more than 30 files is refused whole (REQ-BATCH-001.A2)', reqBatch001A2);
  it('one result holds 56 KB and ends with the call for the rest (REQ-BATCH-001.A3)', reqBatch001A3);
  it('outside, credential, missing and binary entries fail alone (REQ-BATCH-001.A4)', reqBatch001A4);
});

describe('REQ-BATCH-002: specship_edit', () => {
  it('edits across files in one call, in order (REQ-BATCH-002.A1)', reqBatch002A1);
  it('one failing edit writes nothing (REQ-BATCH-002.A2)', reqBatch002A2);
  it('a repeated old_string needs replace_all (REQ-BATCH-002.A3)', reqBatch002A3);
  it('G2, G7 and the project boundary apply (REQ-BATCH-002.A4)', reqBatch002A4);
  it('scope expansion is recorded as after a replace (REQ-BATCH-002.A5)', reqBatch002A5);
  it('a failed write restores the files already written (REQ-BATCH-002.A6)', reqBatch002A6);
});

describe('REQ-BATCH-003: specship_steps', () => {
  it('edit, test and git status run in order in one call (REQ-BATCH-003.A1)', reqBatch003A1, 60_000);
  it('stops at the first failure unless told to go on (REQ-BATCH-003.A2)', reqBatch003A2, 60_000);
  it('each step keeps its own refusals (REQ-BATCH-003.A3)', reqBatch003A3, 60_000);
  it('a batch with a forbidden or unknown tool, or 16 steps, runs nothing (REQ-BATCH-003.A4)', reqBatch003A4, 60_000);
});

describe('REQ-BATCH-004: single-file calls are redirected', () => {
  it('read_file and read_many_files name specship_read (REQ-BATCH-004.A1)', reqBatch004A1);
  it('replace and write_file name specship_edit with the same strings (REQ-BATCH-004.A2)', reqBatch004A2);
  it('outside the project, and guard denials, are unchanged (REQ-BATCH-004.A3)', reqBatch004A3);
  it('guard.batchRedirect: false turns it off (REQ-BATCH-004.A4)', reqBatch004A4);
});

describe('REQ-BATCH-005: plan first, act in batches', () => {
  it('GEMINI.md and the server instructions teach plan → act → verify (REQ-BATCH-005.A1)', reqBatch005A1);
  it('the file-handling commands name the batch tools (REQ-BATCH-005.A2)', reqBatch005A2);
});

describe('REQ-BATCH-006: specship prompts', () => {
  it('counts on the recorded fixture equal an independent count (REQ-BATCH-006.A1)', reqBatch006A1);
  it('batches and redirected calls are counted (REQ-BATCH-006.A2)', reqBatch006A2);
});
