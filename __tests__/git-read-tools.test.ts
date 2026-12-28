/**
 * REQ-GIT-001 — the yolo git read tools report repository state without
 * changing it (specs/lite-git-tools.md).
 *
 * Drives the real ToolHandler.execute against a temp repository, so the
 * assertions are about what git reports and what is left on disk.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import fc from 'fast-check';
import { ToolHandler } from '../src/mcp/tools';
import { buildDiffArgs, buildLogArgs, GitArgumentError } from '../src/git/read';

let repo: string;
let origCwd: string;

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const write = (rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
};
const commit = (msg: string): void => { git('add', '-A'); git('commit', '-q', '-m', msg); };

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-gitread-')));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  git('config', 'commit.gpgsign', 'false');
  write('a.txt', 'one\n');
  write('b.txt', 'bee\n');
  commit('feat: first');
  origCwd = process.cwd();
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(origCwd);
  fs.rmSync(repo, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const res = await new ToolHandler(null).execute(`specship_yolo_git_${name}`, args);
  return { text: res.content.map((c) => c.text).join('\n'), isError: res.isError === true };
}

async function reqGit001A1(): Promise<void> {
  write('a.txt', 'one\ntwo\n');
  git('add', 'a.txt');
  write('b.txt', 'bee\nsting\n');
  write('c.txt', 'new\n');
  const { text, isError } = await call('status');
  expect(isError).toBe(false);
  const s = JSON.parse(text);
  expect(s.branch).toBe('main');
  expect(s.staged.map((f: { path: string }) => f.path)).toEqual(['a.txt']);
  expect(s.modified).toEqual(['b.txt']);
  expect(s.untracked).toEqual(['c.txt']);
}

async function reqGit001A2(): Promise<void> {
  write('a.txt', 'one\nstaged\n');
  git('add', 'a.txt');
  write('b.txt', 'bee\nunstaged\n');
  const staged = await call('diff', { staged: true });
  expect(staged.text).toContain('+staged');
  expect(staged.text).not.toContain('+unstaged');

  git('checkout', '-q', '-b', 'feature');
  git('stash', '-q');
  write('f.txt', 'feature\n');
  commit('feat: feature file');
  const range = await call('diff', { revisionRange: 'main..feature' });
  expect(range.text).toContain('+feature');

  const ns = await call('diff', { from: 'main', to: 'feature', nameStatus: true });
  const lines = ns.text.trim().split('\n');
  expect(lines).toEqual(['A\tf.txt']);
}

async function reqGit001A3(): Promise<void> {
  for (let i = 0; i < 12; i++) { write('a.txt', `v${i}\n`); commit(`chore: c${i}`); }
  const def = JSON.parse((await call('log')).text);
  expect(def.commits).toHaveLength(10);
  expect(def.commits[0].subject).toBe('chore: c11');

  const many = JSON.parse((await call('log', { maxCount: 1000 })).text);
  expect(many.commits.length).toBeLessThanOrEqual(200);
  expect(many.commits).toHaveLength(13);

  const one = await call('log', { maxCount: 3, oneline: true });
  expect(one.text.trim().split('\n')).toHaveLength(3);
}

async function reqGit001A4(): Promise<void> {
  write('a.txt', 'one\nchanged\n');
  git('add', 'a.txt');
  write('b.txt', 'dirty\n');
  write('u.txt', 'untracked\n');
  const snap = () => ({
    porcelain: git('status', '--porcelain'),
    refs: git('for-each-ref'),
    head: git('rev-parse', 'HEAD'),
    config: fs.readFileSync(path.join(repo, '.git', 'config'), 'utf8'),
  });
  const before = snap();
  await call('status');
  await call('diff', {});
  await call('diff', { staged: true, stat: true });
  await call('log', { maxCount: 5, stat: true });
  await call('show', {});
  await call('blame', { filePath: 'a.txt' });
  expect(snap()).toEqual(before);
}

async function reqGit001A5(): Promise<void> {
  const before = git('status', '--porcelain');
  for (const [tool, args] of [
    ['diff', { revisionRange: '--output=/tmp/x' }],
    ['diff', { from: '-p' }],
    ['diff', { to: '--ext-diff' }],
    ['diff', { filePath: '--cached' }],
    ['log', { revisionRange: '--all' }],
    ['show', { revision: '--format=%H' }],
    ['blame', { filePath: '-L1,1' }],
  ] as const) {
    const res = await call(tool, args as Record<string, unknown>);
    expect(res.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
    expect(res.text).toMatch(/invalid argument/i);
  }
  expect(git('status', '--porcelain')).toBe(before);
}

async function reqGit001ShowBlame(): Promise<void> {
  const show = await call('show', { stat: true });
  expect(show.isError).toBe(false);
  expect(show.text).toContain('feat: first');
  const blame = await call('blame', { filePath: 'b.txt', startLine: 1, endLine: 1 });
  expect(blame.isError).toBe(false);
  expect(blame.text).toContain('bee');
  const missing = await call('blame', {});
  expect(missing.isError).toBe(true);
}

// ------------------------------------------------------------------ properties

const VALUE = fc.stringMatching(/^[A-Za-z0-9._/~^-]{1,30}$/);
const OPT = fc.option(VALUE, { nil: undefined });

async function reqGit001P1(): Promise<void> {
  fc.assert(
    fc.property(fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(), OPT, OPT, OPT, OPT,
      (staged, stat, nameStatus, nameOnly, revisionRange, from, to, filePath) => {
        const input = { staged, stat, nameStatus, nameOnly, revisionRange, from, to, filePath };
        const supplied = [revisionRange, from, to, filePath].filter((v): v is string => v !== undefined);
        let args: string[];
        try {
          args = buildDiffArgs(input);
        } catch (e) {
          expect(e).toBeInstanceOf(GitArgumentError);
          expect(supplied.some((v) => v.startsWith('-'))).toBe(true);
          return;
        }
        const sep = args.indexOf('--');
        if (filePath !== undefined) {
          expect(sep).toBeGreaterThan(-1);
          expect(args.slice(sep + 1)).toEqual([filePath]);
        }
        // Every supplied value was checked, so none starts with "-".
        for (const v of supplied) expect(v.startsWith('-')).toBe(false);
        // The revision placed is the range, else from..to, else from — as one
        // whole argument before the separator, never an option.
        const before = sep === -1 ? args : args.slice(0, sep);
        const rev = revisionRange ?? (from && to ? `${from}..${to}` : from);
        if (rev !== undefined) expect(before).toContain(rev);
        for (const a of before.slice(3)) {
          if (a.startsWith('-')) expect(['--staged', '--stat', '--name-status', '--name-only']).toContain(a);
        }
      }),
  );
}

async function reqGit001P2(): Promise<void> {
  fc.assert(
    fc.property(
      fc.oneof(fc.constant(undefined), fc.integer({ min: -5, max: 1000 }), fc.double({ min: 0, max: 1000, noNaN: true })),
      fc.boolean(), fc.boolean(), fc.constantFrom(undefined, 'main..HEAD', 'HEAD~3..HEAD'),
      (maxCount, oneline, stat, revisionRange) => {
        const args = buildLogArgs({ maxCount, oneline, stat, revisionRange });
        const n = Number(args[args.indexOf('-n') + 1]);
        const expected = typeof maxCount === 'number' && maxCount >= 1 ? Math.min(200, Math.max(1, Math.floor(maxCount))) : 10;
        expect(n).toBe(expected);
      }),
  );
}

describe('yolo git read tools (REQ-GIT-001)', () => {
  it('REQ-GIT-001.A1: status lists branch and staged, modified, untracked files', reqGit001A1);
  it('REQ-GIT-001.A2: diff shows staged only, a range, and name-status', reqGit001A2);
  it('REQ-GIT-001.A3: log returns 10 by default and at most 200', reqGit001A3);
  it('REQ-GIT-001.A4: read tools leave status, refs, HEAD and config unchanged', reqGit001A4);
  it('REQ-GIT-001.A5: a value starting with - is refused and git is not run', reqGit001A5);
  it('REQ-GIT-001: show and blame report a commit and a file', reqGit001ShowBlame);
  it('REQ-GIT-001.P1: supplied values never reach git as options', reqGit001P1);
  it('REQ-GIT-001.P2: the log count is capped at 200 and defaults to 10', reqGit001P2);
});
