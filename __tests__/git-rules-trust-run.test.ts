/**
 * REQ-GIT-009 — branch rules come from specship.config.json;
 * REQ-GIT-010 — the trust policies cover every yolo git tool;
 * REQ-GIT-011 — git failures come back as tool errors and never hang
 * (specs/lite-git-tools.md).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import { execFileSync } from 'child_process';
import fc from 'fast-check';
import { ToolHandler } from '../src/mcp/tools';
import { loadGitRules, isProtectedBranch, DEFAULT_PROTECTED_BRANCHES } from '../src/git/policy';
import { runGit } from '../src/git/run';
import { gitFailure } from '../src/mcp/git-tools';
import { ReadOnlySpecShipTools, YoloGitReadTools, YoloGitWriteTools } from '../src/mcp/readonly-tools';
import { renderGeminiPolicyToml, renderGeminiAdminPolicyToml } from '../src/installer/targets/gemini';

let base: string;
let repo: string;
let origCwd: string;
const origEnv = { ...process.env };

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-gitrules-')));
  repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 'T');
  git(repo, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'feat: first');
  origCwd = process.cwd();
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(origCwd);
  process.env = { ...origEnv };
  fs.rmSync(base, { recursive: true, force: true });
});

const writeConfig = (cfg: unknown): void =>
  fs.writeFileSync(path.join(repo, 'specship.config.json'), JSON.stringify(cfg));

async function status(): Promise<Record<string, unknown>> {
  const res = await new ToolHandler(null).execute('specship_yolo_git_status', {});
  expect(res.isError).not.toBe(true);
  return JSON.parse(res.content[0]!.text);
}

// ------------------------------------------------------------------ REQ-GIT-009

async function reqGit009A1(): Promise<void> {
  const rules = loadGitRules(repo);
  expect(rules.protectedBranches).toEqual(['main', 'master', 'develop', 'release/*']);
  expect(rules.warning).toBeUndefined();
  for (const b of ['main', 'master', 'develop', 'release/1.2']) expect(isProtectedBranch(b, rules.protectedBranches), b).toBe(true);
  expect(isProtectedBranch('feature/x', rules.protectedBranches)).toBe(false);
  const s = await status();
  expect(s.protectedBranch).toBe(true);
}

async function reqGit009A2(): Promise<void> {
  writeConfig({ git: { protectedBranches: ['trunk', 'hotfix/*'] } });
  const rules = loadGitRules(repo);
  expect(isProtectedBranch('trunk', rules.protectedBranches)).toBe(true);
  expect(isProtectedBranch('hotfix/9', rules.protectedBranches)).toBe(true);
  expect(isProtectedBranch('main', rules.protectedBranches)).toBe(false);
  expect((await status()).protectedBranch).toBe(false);
}

async function reqGit009A3(): Promise<void> {
  for (const cfg of [{ git: 'main' }, { git: { protectedBranches: ['main', 7] } }, { git: { protectedBranches: 'main' } }]) {
    writeConfig(cfg);
    const rules = loadGitRules(repo);
    expect(rules.protectedBranches, JSON.stringify(cfg)).toEqual([...DEFAULT_PROTECTED_BRANCHES]);
    expect(rules.warning).toMatch(/specship\.config\.json/);
    const s = await status();
    expect(s.configWarning).toBe(rules.warning);
  }
  fs.writeFileSync(path.join(repo, 'specship.config.json'), '{ not json');
  expect(loadGitRules(repo).warning).toMatch(/specship\.config\.json/);
}

const NAME = fc.stringMatching(/^[a-z0-9-]{1,8}$/);

async function reqGit009P1(): Promise<void> {
  fc.assert(
    fc.property(
      fc.array(fc.oneof(NAME, NAME.map((n) => `${n}/*`)), { maxLength: 4 }),
      fc.oneof(NAME, fc.tuple(NAME, NAME).map(([a, b]) => `${a}/${b}`)),
      fc.nat(),
      (rules, generated, pick) => {
        const named = rules.length ? rules[pick % rules.length]!.replace(/\/\*$/, '') : generated;
        const branch = pick % 3 === 0 ? named : generated;
        const expected = rules.some((r) => (r.endsWith('/*') ? branch.startsWith(r.slice(0, -1)) : branch === r));
        expect(isProtectedBranch(branch, rules)).toBe(expected);
      }),
    { numRuns: 1000 },
  );
}

// ------------------------------------------------------------------ REQ-GIT-010

const ALL_GIT = [
  'specship_yolo_git_repos', 'specship_yolo_git_status', 'specship_yolo_git_diff', 'specship_yolo_git_log', 'specship_yolo_git_show',
  'specship_yolo_git_blame', 'specship_yolo_git_raw', 'specship_yolo_git_add', 'specship_yolo_git_commit',
  'specship_yolo_git_smart_commit', 'specship_yolo_git_push',
  'specship_yolo_git_branch', 'specship_yolo_git_sync', 'specship_yolo_git_stash', 'specship_yolo_git_unstage',
];

/** The tool names of every `decision = "allow"` rule for mcpName specship. */
function allowedTools(toml: string): string[] {
  return toml.split('[[rule]]').slice(1)
    .filter((r) => r.includes('mcpName = "specship"') && r.includes('decision = "allow"'))
    .flatMap((r) => [...(/toolName = \[([^\]]*)\]/.exec(r)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]!));
}

async function reqGit010A1(): Promise<void> {
  for (const toml of [renderGeminiPolicyToml(), renderGeminiAdminPolicyToml()]) {
    const allowed = allowedTools(toml);
    for (const t of ALL_GIT) expect(allowed, t).toContain(t);
  }
}

async function reqGit010A2(): Promise<void> {
  const deny = renderGeminiAdminPolicyToml().split('[[rule]]').find((r) => r.includes('run_shell_command'))!;
  expect(deny).toContain('decision = "deny"');
  expect(deny).toContain('"git push"');
}

async function reqGit010A3(): Promise<void> {
  expect([...YoloGitReadTools, ...YoloGitWriteTools].sort()).toEqual([...ALL_GIT].sort());
  for (const t of YoloGitReadTools) expect(ReadOnlySpecShipTools).toContain(t);
  for (const t of YoloGitWriteTools) expect(ReadOnlySpecShipTools).not.toContain(t);
  // Every read tool named in the policies exists on the server.
  const served = new Set((await import('../src/mcp/tools')).tools.map((t) => t.name));
  for (const t of YoloGitReadTools) expect(served.has(t), t).toBe(true);
  // The write tools are served too, except push (REQ-GIT-008, not built yet).
  for (const t of YoloGitWriteTools.filter((x) => x !== 'specship_yolo_git_push')) expect(served.has(t), t).toBe(true);
}

// ------------------------------------------------------------------ REQ-GIT-011

/** Put a fake `git` first on PATH that runs `body`. */
function fakeGit(body: string): void {
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
}

async function reqGit011A1(): Promise<void> {
  fakeGit('sleep 20');
  const started = Date.now();
  const r = await runGit(repo, ['status'], { timeoutMs: 300 });
  expect(Date.now() - started).toBeLessThan(5000);
  expect(r.timedOut).toBe(true);
  const res = gitFailure('status', r);
  expect(res.isError).toBe(true);
  expect(res.content[0]!.text).toMatch(/0\.3 s/);
  expect(res.content[0]!.text).not.toContain('\n');
  expect(gitFailure('push', { ...r, timeoutMs: 120_000 }).content[0]!.text).toMatch(/120 s/);
}

async function reqGit011A2(): Promise<void> {
  const big = 'x'.repeat(99) + '\n';
  fs.writeFileSync(path.join(repo, 'big.txt'), big.repeat(13_000)); // 1.3 MB
  git(repo, 'add', 'big.txt');
  const small = await runGit(repo, ['diff', '--staged'], { maxBytes: 500 });
  expect(small.truncated).toBe(true);
  expect(Buffer.byteLength(small.stdout)).toBe(500);
  const res = await new ToolHandler(null).execute('specship_yolo_git_diff', { staged: true });
  expect(res.isError).not.toBe(true);
  const text = res.content[0]!.text;
  expect(text).toMatch(/\[output truncated at 1 MB\]$/);
  expect(Buffer.byteLength(text)).toBeLessThan(1024 * 1024 + 100);
}

async function reqGit011A3(): Promise<void> {
  // A remote that always asks for credentials. Global and system git config are
  // left out so no stored credential or helper of the developer's answers.
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const emptyGlobal = path.join(base, 'empty.gitconfig');
  fs.writeFileSync(emptyGlobal, '');
  process.env.GIT_CONFIG_GLOBAL = emptyGlobal;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  try {
    const started = Date.now();
    const r = await runGit(repo, ['push', `http://127.0.0.1:${port}/r.git`, 'main'], { timeoutMs: 120_000 });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(r.timedOut).toBe(false);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toMatch(/terminal prompts disabled|could not read Username|Authentication failed/i);
  } finally {
    server.close();
  }
}

async function reqGit011Errors(): Promise<void> {
  const res = await new ToolHandler(null).execute('specship_yolo_git_show', { revision: 'no-such-rev' });
  expect(res.isError).toBe(true);
  const text = res.content[0]!.text;
  expect(text).toMatch(/^git show failed: /);
  expect(text).not.toContain('\n');
  expect(text).not.toMatch(/\bat .*\.(ts|js):\d+/);
}

describe('yolo git branch rules (REQ-GIT-009)', () => {
  it('REQ-GIT-009.A1: defaults protect main, master, develop, release/*', reqGit009A1);
  it('REQ-GIT-009.A2: git.protectedBranches replaces the defaults', reqGit009A2);
  it('REQ-GIT-009.A3: an invalid git section falls back with a warning', reqGit009A3);
  it('REQ-GIT-009.P1: protected exactly when named or under a prefix/* rule', reqGit009P1);
});

describe('yolo git trust policies (REQ-GIT-010)', () => {
  it('REQ-GIT-010.A1: both policies allow all fifteen git tools', reqGit010A1);
  it('REQ-GIT-010.A2: the admin policy still denies git push in the shell', reqGit010A2);
  it('REQ-GIT-010.A3: the seven read tools are read-only, the eight write tools are not', reqGit010A3);
});

describe('yolo git runner (REQ-GIT-011)', () => {
  it('REQ-GIT-011.A1: a git call over its time limit is stopped and named', reqGit011A1);
  it('REQ-GIT-011.A2: output over the limit is cut with a note', reqGit011A2);
  it('REQ-GIT-011.A3: a remote asking for credentials fails instead of waiting', reqGit011A3, 30_000);
  it('REQ-GIT-011: a git failure is a one-line tool error, not a stack trace', reqGit011Errors);
});
