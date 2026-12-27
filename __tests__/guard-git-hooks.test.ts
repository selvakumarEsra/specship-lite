/**
 * GUARD-DOC REQ-GUARD-012 — layer 3: the pre-commit and pre-push guard hooks
 * in a real git repository (with a local bare remote), calling the built CLI
 * through a `specship` shim on PATH.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installGuardGitHooks, removeGuardGitHooks } from '../src/guard/git-guard';
import { emptyWorkState, readWorkState, writeWorkState, type WorkState } from '../src/guard/work-state';
import { recordBypass } from '../src/lifecycle/approve';
import { BIN } from './helpers/telemetry-fixtures';

let tmp: string;
let repo: string;
let remote: string;
let binDir: string;
const saved: Record<string, string | undefined> = {};
const GIT_ENV: Record<string, string> = {
  // Never read or write the developer's own git config or global hooks.
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Dev',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Dev',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
};

beforeAll(() => {
  for (const [k, v] of Object.entries(GIT_ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  delete process.env.GEMINI_CLI;
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function git(args: string[], cwd = repo): { status: number; out: string } {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}` },
  });
  return { status: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-git-'));
  repo = path.join(tmp, 'repo');
  remote = path.join(tmp, 'remote.git');
  binDir = path.join(tmp, 'bin');
  fs.mkdirSync(repo);
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(binDir, 'specship'), `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`, { mode: 0o755 });
  git(['init', '-q', '-b', 'main']);
  git(['init', '-q', '--bare', remote], tmp);
  git(['remote', 'add', 'origin', remote]);
  fs.mkdirSync(path.join(repo, '.specship'));
  fs.writeFileSync(path.join(repo, '.gitignore'), '.specship/\n');
  fs.writeFileSync(path.join(repo, 'README.md'), '# r\n');
  git(['add', '.']);
  expect(git(['commit', '-q', '-m', 'init']).status).toBe(0);
  expect(git(['push', '-q', '-u', 'origin', 'main']).status).toBe(0);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function setState(state: WorkState['state'], extra: Partial<WorkState> = {}): void {
  writeWorkState(repo, { ...emptyWorkState(), ...readWorkState(repo), state, ...extra });
}

function commitFile(rel: string, body = `${Date.now()}-${Math.random()}\n`): { status: number; out: string } {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), body);
  git(['add', rel]);
  return git(['commit', '-q', '-m', `change ${rel}`]);
}

function reqGuard012A1(): void {
  const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\necho user-line\n', { mode: 0o755 });
  installGuardGitHooks(repo);
  installGuardGitHooks(repo);
  const text = fs.readFileSync(hook, 'utf-8');
  expect(text.match(/>>> specship guard hook >>>/g)?.length).toBe(1);
  expect(text).toContain('echo user-line');
  expect(fs.readFileSync(path.join(repo, '.git', 'hooks', 'pre-push'), 'utf-8')).toContain('specship guard pre-push');
  expect(removeGuardGitHooks(repo).sort()).toEqual(['pre-commit', 'pre-push']);
  expect(fs.readFileSync(hook, 'utf-8')).toBe('#!/bin/sh\necho user-line\n');
  expect(fs.existsSync(path.join(repo, '.git', 'hooks', 'pre-push'))).toBe(false);
}

function reqGuard012A2(): void {
  installGuardGitHooks(repo);
  setState('idle');
  const refused = commitFile('src/a.ts');
  expect(refused.status).not.toBe(0);
  expect(refused.out).toContain('/specship:start');
  git(['reset', '-q']);
  expect(commitFile('specs/a.md').status).toBe(0);
  setState('building');
  expect(commitFile('src/a.ts').status).toBe(0);
}

function reqGuard012A3(): void {
  installGuardGitHooks(repo);
  setState('building');
  git(['checkout', '-q', '-b', 'feature/x']);
  expect(commitFile('src/a.ts').status).toBe(0);
  const refused = git(['push', '-q', 'origin', 'feature/x']);
  expect(refused.status).not.toBe(0);
  expect(refused.out).toContain('approval 2');
  setState('awaiting-final', { approvals: [{ stage: 2, by: 'dev', at: new Date().toISOString() }] });
  expect(git(['push', '-q', 'origin', 'feature/x']).status).toBe(0);
}

function reqGuard012A4(): void {
  installGuardGitHooks(repo);
  setState('idle');
  const r = recordBypass({ projectRoot: repo, reason: 'hotfix INC-42', env: {} });
  expect(r.ok).toBe(true);
  expect(commitFile('src/hotfix.ts').status).toBe(0);
  const s = readWorkState(repo);
  expect(s.bypasses).toHaveLength(1);
  expect(s.bypasses[0].reason).toBe('hotfix INC-42');
  expect(s.bypasses[0].consumedAt).toBeTruthy();
  const next = commitFile('src/other.ts');
  expect(next.status).not.toBe(0);
}

describe('REQ-GUARD-012 — git guard hooks', () => {
  it('REQ-GUARD-012.A1: install is idempotent, keeps user lines, and removal deletes only the block', reqGuard012A1);
  it('REQ-GUARD-012.A2: pre-commit refuses source outside building; specs always pass', reqGuard012A2, 60_000);
  it('REQ-GUARD-012.A3: pre-push refuses source commits until approval 2', reqGuard012A3, 60_000);
  it('REQ-GUARD-012.A4: a bypass lets exactly one source commit through and is recorded', reqGuard012A4, 60_000);
});
