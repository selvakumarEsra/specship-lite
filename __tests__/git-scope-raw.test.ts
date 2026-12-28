/**
 * REQ-GIT-002 — every yolo git tool acts only on the project or one of its
 * worktrees; REQ-GIT-003 — specship_yolo_git_raw runs only allowlisted
 * read-only git commands (specs/lite-git-tools.md).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import fc from 'fast-check';
import { ToolHandler } from '../src/mcp/tools';
import { decideRepoScope, decideRawArgs, RAW_SUBCOMMANDS, RAW_REFUSED_OPTIONS, BRANCH_READ_OPTIONS } from '../src/git/policy';

let base: string;
let repo: string;
let origCwd: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-gitscope-')));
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
  fs.rmSync(base, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const res = await new ToolHandler(null).execute(`specship_yolo_git_${name}`, args);
  return { text: res.content.map((c) => c.text).join('\n'), isError: res.isError === true };
}

// ------------------------------------------------------------------ REQ-GIT-002

async function reqGit002A1(): Promise<void> {
  const r = await call('status');
  expect(r.isError).toBe(false);
  expect(JSON.parse(r.text).branch).toBe('main');
}

async function reqGit002A2(): Promise<void> {
  const wt = path.join(base, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature/wt', wt);
  const r = await call('status', { repoPath: wt });
  expect(r.isError).toBe(false);
  expect(JSON.parse(r.text).branch).toBe('feature/wt');
  const viaRaw = await call('raw', { repoPath: wt, args: ['rev-parse', '--abbrev-ref', 'HEAD'] });
  expect(viaRaw.text.trim()).toBe('feature/wt');
}

async function reqGit002A3(): Promise<void> {
  const other = path.join(base, 'other');
  fs.mkdirSync(other);
  git(other, 'init', '-q');
  const outside = await call('status', { repoPath: other });
  expect(outside.isError).toBe(true);
  expect(outside.text).toContain(other);

  fs.symlinkSync(other, path.join(repo, 'link'));
  const viaLink = await call('log', { repoPath: path.join(repo, 'link') });
  expect(viaLink.isError).toBe(true);
  expect(viaLink.text).toContain(other);

  const sub = await call('status', { repoPath: path.join(repo, 'nested') });
  expect(sub.isError).toBe(true);
}

const SEG = fc.stringMatching(/^[a-z0-9_-]{1,8}$/);
const ABS = (min: number, max: number) => fc.array(SEG, { minLength: min, maxLength: max }).map((a) => '/' + a.join('/'));

async function reqGit002P1(): Promise<void> {
  const inside = (p: string, dir: string): boolean => p === dir || p.startsWith(`${dir}/`);
  fc.assert(
    fc.property(
      ABS(1, 3), fc.nat(), fc.nat(), fc.array(SEG, { minLength: 1, maxLength: 3 }), SEG, fc.boolean(), fc.boolean(),
      (project, projForm, repoForm, child, other, hasProj, hasRepo) => {
        const parent = path.dirname(project);
        const projBase = [project, parent, path.join('/', other, 'elsewhere')][projForm % 3]!;
        const projectGitDir = hasProj ? path.join(projBase, '.git') : null;
        const repoBase = [
          projectGitDir ? projBase : project,
          path.join(project, ...child),
          parent,
          path.join(parent, other),
          `${project}/${child[0]}/../../${other}`,
        ][repoForm % 5]!;
        const repoGitDir = hasRepo ? path.join(repoBase, '.git') : null;
        const accepted = decideRepoScope(project, projectGitDir, repoGitDir);
        const expected = repoGitDir !== null && (
          inside(path.resolve(repoGitDir), project)
          || (projectGitDir !== null && path.resolve(repoGitDir) === path.resolve(projectGitDir))
        );
        expect(accepted).toBe(expected);
      }),
    { numRuns: 2000 },
  );
}

// ------------------------------------------------------------------ REQ-GIT-003

async function reqGit003A1(): Promise<void> {
  git(repo, 'checkout', '-q', '-b', 'feature');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'feat: b');
  const log = await call('raw', { args: ['log', 'main..HEAD', '--oneline'] });
  expect(log.isError).toBe(false);
  expect(log.text).toContain('feat: b');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n');
  const stat = await call('raw', { args: ['diff', '--stat'] });
  expect(stat.text).toContain('a.txt');
  const br = await call('raw', { args: ['branch', '-a'] });
  expect(br.text).toContain('feature');
}

async function reqGit003A2(): Promise<void> {
  const head = git(repo, 'rev-parse', 'HEAD');
  const cfg = fs.readFileSync(path.join(repo, '.git', 'config'), 'utf8');
  for (const args of [
    ['push'], ['commit', '-m', 'x'], ['reset', '--hard'], ['config', 'user.name', 'x'],
    ['branch', '-D', 'x'], ['-c', 'core.pager=sh', 'log'], ['diff', '--output=/tmp/ss-x'],
  ]) {
    const r = await call('raw', { args });
    expect(r.isError, args.join(' ')).toBe(true);
    expect(r.text).toMatch(/refused/i);
  }
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  expect(fs.readFileSync(path.join(repo, '.git', 'config'), 'utf8')).toBe(cfg);
  expect(fs.existsSync('/tmp/ss-x')).toBe(false);
}

async function reqGit003A3(): Promise<void> {
  for (const args of [[], undefined, 'log']) {
    const r = await call('raw', { args });
    expect(r.isError).toBe(true);
  }
}

async function reqGit003A4(): Promise<void> {
  for (const args of [['branch', 'new-name'], ['branch', '-a', 'new-name']]) {
    expect((await call('raw', { args })).isError, args.join(' ')).toBe(true);
  }
  const listed = await call('raw', { args: ['branch', '--list', 'feat*'] });
  expect(listed.isError).toBe(false);
  expect(git(repo, 'branch', '--list', 'new-name')).toBe('');
}

async function reqGit003A5(): Promise<void> {
  for (const args of [['diff', '--no-index', '/etc/hosts', '/dev/null'], ['blame', '--contents', '/etc/hosts', 'a.txt']]) {
    const r = await call('raw', { args });
    expect(r.isError, args.join(' ')).toBe(true);
  }
}

async function reqGit003A6(): Promise<void> {
  const marker = path.join(base, 'ran-external');
  const script = path.join(base, 'ext.sh');
  fs.writeFileSync(script, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
  git(repo, 'config', 'diff.external', script);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
  expect((await call('raw', { args: ['diff'] })).isError).toBe(false);
  expect((await call('raw', { args: ['show'] })).isError).toBe(false);
  expect((await call('raw', { args: ['log', '-p', '-1'] })).isError).toBe(false);
  expect(fs.existsSync(marker)).toBe(false);
}

const WRITE = ['push', 'commit', 'reset', 'checkout', 'switch', 'merge', 'rebase', 'config', 'remote', 'tag', 'clean', 'stash', 'rm', 'mv', 'apply'];
const GLOBAL = ['-c', '-C', '--git-dir', '--work-tree', '--exec-path', '-p'];
const BENIGN = ['--oneline', '--stat', '-n', '5', 'HEAD', 'main..HEAD'];
const MUTATORS = ['-d', '-D', '-m', '-M', '--delete', '-f'];

/** The read-only forms of REQ-SHELL-008, as a model for the property. */
function readFormOk(first: string, rest: string[]): boolean {
  if (first === 'reflog') return rest[0] === undefined || rest[0].startsWith('-') || ['show', 'exists'].includes(rest[0]);
  if (first === 'remote') return rest.length === 0 || (rest.length === 1 && rest[0] === '-v') || ['show', 'get-url'].includes(rest[0]!);
  if (first === 'worktree') return rest[0] === 'list';
  if (first === 'tag') {
    let listing = rest.includes('-l') || rest.includes('--list');
    for (const a of rest) {
      if (a.startsWith('-')) {
        if (/^-n\d*$/.test(a)) { listing = true; continue; }
        if (!['-l', '--list', '-i'].includes(a)) return false;
      } else if (!listing) return false;
    }
  }
  return true;
}

async function reqGit003P1(): Promise<void> {
  const refused = [...RAW_REFUSED_OPTIONS, ...RAW_REFUSED_OPTIONS.map((o) => `${o}=x`)];
  fc.assert(
    fc.property(
      fc.constantFrom(...RAW_SUBCOMMANDS, ...WRITE, ...GLOBAL),
      fc.array(fc.constantFrom(...BENIGN, ...refused, ...BRANCH_READ_OPTIONS, ...MUTATORS), { maxLength: 5 }),
      (first, rest) => {
        const args = [first, ...rest];
        const isRefused = (a: string) => RAW_REFUSED_OPTIONS.some((o) => a === o || a.startsWith(`${o}=`));
        const branchOk = first !== 'branch' || (
          rest.filter((a) => a.startsWith('-')).every((a) => (BRANCH_READ_OPTIONS as readonly string[]).includes(a))
          && (!rest.some((a) => !a.startsWith('-')) || rest.includes('--list'))
        );
        const expected = (RAW_SUBCOMMANDS as readonly string[]).includes(first) && !args.some(isRefused) && branchOk && readFormOk(first, rest);
        expect(decideRawArgs(args).allow).toBe(expected);
      }),
    { numRuns: 2000 },
  );
}

describe('yolo git scope (REQ-GIT-002)', () => {
  it('REQ-GIT-002.A1: no repoPath acts on the project root', reqGit002A1);
  it('REQ-GIT-002.A2: a worktree of the project is accepted', reqGit002A2);
  it('REQ-GIT-002.A3: outside paths, symlinks out and subfolders are refused', reqGit002A3);
  it('REQ-GIT-002.P1: a repository is accepted only when its git folder belongs to the project', reqGit002P1);
});

describe('yolo git raw (REQ-GIT-003)', () => {
  it('REQ-GIT-003.A1: allowlisted read commands run', reqGit003A1);
  it('REQ-GIT-003.A2: write commands and refused options are refused; nothing changes', reqGit003A2);
  it('REQ-GIT-003.A3: an empty or missing args list is refused', reqGit003A3);
  it('REQ-GIT-003.A4: branch with a name needs --list; no branch is created', reqGit003A4);
  it('REQ-GIT-003.A5: --no-index and --contents are refused', reqGit003A5);
  it('REQ-GIT-003.A6: repository config cannot make diff/show/log run a program', reqGit003A6);
  it('REQ-GIT-003.P1: nothing outside the allowlist is ever allowed', reqGit003P1);
});
