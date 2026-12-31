/**
 * REQ-GATE-010 — a build stage finds the project from its worktree
 * (specs/lite-gate-and-commands.md). Real git worktrees in a temp dir.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findNearestSpecShipRoot, mainCheckoutOfWorktree } from '../src/directory';
import { resolveWorkRoot } from '../src/guard/work-state';
import { editBatch } from '../src/mcp/batch-tools';

let tmp: string;

function git(args: string[], cwd: string): void {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}

function initialize(dir: string): void {
  fs.mkdirSync(path.join(dir, '.specship'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.specship', 'specship.db'), '');
}

/** A main checkout with one commit and a linked worktree elsewhere. */
function repoWithWorktree(): { main: string; wt: string } {
  const main = path.join(tmp, 'project');
  fs.mkdirSync(main);
  git(['init', '-q', '-b', 'main'], main);
  fs.writeFileSync(path.join(main, 'a.txt'), 'a');
  git(['add', '.'], main);
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'a'], main);
  const wt = path.join(tmp, 'elsewhere', 'worktrees', 'build-1');
  git(['worktree', 'add', '-q', '-b', 'feature/x', wt], main);
  return { main: fs.realpathSync(main), wt };
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-root-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function reqGate010A1(): void {
  const { main, wt } = repoWithWorktree();
  initialize(main);
  fs.mkdirSync(path.join(wt, 'src', 'deep'), { recursive: true });
  expect(fs.realpathSync(mainCheckoutOfWorktree(path.join(wt, 'src', 'deep'))!)).toBe(main);
  expect(fs.realpathSync(findNearestSpecShipRoot(path.join(wt, 'src', 'deep'))!)).toBe(main);
  // An index inside the worktree itself still wins.
  initialize(wt);
  expect(findNearestSpecShipRoot(path.join(wt, 'src'))).toBe(path.resolve(wt));
}

function reqGate010A2(): void {
  const { wt } = repoWithWorktree();
  // The main checkout is not initialized.
  expect(findNearestSpecShipRoot(wt)).toBeNull();
  // Not a gitdir pointer, and a pointer to nowhere.
  const fake = path.join(tmp, 'fake');
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, '.git'), 'hello\n');
  expect(mainCheckoutOfWorktree(fake)).toBeNull();
  fs.writeFileSync(path.join(fake, '.git'), `gitdir: ${path.join(tmp, 'missing', '.git', 'worktrees', 'x')}\n`);
  expect(findNearestSpecShipRoot(fake)).toBeNull();
}

function reqGate010A3(): void {
  const { main, wt } = repoWithWorktree();
  initialize(main);
  // The build's own index (or tracked team files) in the worktree.
  initialize(wt);
  fs.mkdirSync(path.join(wt, '.specship', 'workflows'), { recursive: true });
  expect(fs.realpathSync(resolveWorkRoot(wt))).toBe(main);
  // Outside a worktree the nearest .specship/ still owns it.
  expect(fs.realpathSync(resolveWorkRoot(main))).toBe(main);
}

function reqGate010A4(): void {
  const { main, wt } = repoWithWorktree();
  initialize(main);
  initialize(wt);
  const edit = [{ path: '__tests__/redeem.test.ts', content: 'export {};\n' }];
  // No work state in the main checkout: idle, so a test file is refused.
  const refused = editBatch(wt, edit);
  expect(refused.isError).toBe(true);
  expect(JSON.stringify(refused.content)).toContain('state: idle');
  // The main checkout is building: the same edit is written, in the worktree.
  fs.mkdirSync(path.join(main, '.specship', 'session'), { recursive: true });
  fs.writeFileSync(path.join(main, '.specship', 'session', 'work.json'), JSON.stringify({ state: 'building', stage: 'tests-first', requirement: 'REQ-X-001' }));
  const written = editBatch(wt, edit);
  expect(written.isError, JSON.stringify(written.content)).toBeFalsy();
  expect(fs.readFileSync(path.join(wt, '__tests__', 'redeem.test.ts'), 'utf8')).toBe('export {};\n');
  expect(fs.existsSync(path.join(main, '__tests__'))).toBe(false);
}

describe('REQ-GATE-010 — a build stage finds the project from its worktree', () => {
  it('REQ-GATE-010.A1: a linked worktree resolves to its initialized main checkout', reqGate010A1);
  it('REQ-GATE-010.A3: the work state resolves to the main checkout even with a .specship/ in the worktree', reqGate010A3);
  it('REQ-GATE-010.A4: specship_edit in an indexed worktree follows the main checkout\'s work state and writes in the worktree', reqGate010A4);
  it('REQ-GATE-010.A2: a malformed or uninitialized pointer resolves to null', reqGate010A2);
});
