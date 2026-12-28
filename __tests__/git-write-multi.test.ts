/**
 * GIT-DOC — repositories inside the project folder (REQ-GIT-002, REQ-GIT-012)
 * and the guarded write tools (REQ-GIT-004..007), on real repositories.
 *
 * The layout matrix runs every tool over every way a project folder and its
 * repositories can be arranged: the folder is a repository, sits inside one,
 * or only holds several (at any depth, with spaces in names); a repository
 * nested inside another; submodules; worktrees inside and outside the
 * project; symlinks; a repository with no commits; a detached HEAD.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import fc from 'fast-check';
import { ToolHandler } from '../src/mcp/tools';
import { planStaging, decideCommit, completeCommitMessage, isProtectedBranch, DEFAULT_PROTECTED_BRANCHES, COMMIT_TYPES } from '../src/git/policy';
import { decidePreCommit } from '../src/guard/git-guard';
import { isGuardFile } from '../src/guard/guardrails';
import { emptyWorkState, writeWorkState, readWorkState, WORK_STATES, type WorkState } from '../src/guard/work-state';

const T = 120_000;
let base: string;
let project: string;
let origCwd: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const real = (p: string): string => fs.realpathSync(p);
const write = (file: string, body = 'x\n'): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };

/** A repository at `dir` on `branch`, with one commit unless `empty`. */
function mkRepo(dir: string, opts: { branch?: string; empty?: boolean } = {}): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', opts.branch ?? 'feature/x');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 'T');
  git(dir, 'config', 'commit.gpgsign', 'false');
  if (!opts.empty) {
    write(path.join(dir, 'README.md'), `# ${path.basename(dir)}\n`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'chore: init');
  }
  return real(dir);
}

function setState(patch: Partial<WorkState>): void {
  writeWorkState(project, { ...emptyWorkState(), ...patch });
}

beforeEach(() => {
  base = real(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-gitmulti-')));
  project = path.join(base, 'AOE');
  fs.mkdirSync(path.join(project, '.specship'), { recursive: true });
  origCwd = process.cwd();
  process.chdir(project);
  setState({ state: 'building', requirement: undefined });
});

afterEach(() => {
  process.chdir(origCwd);
  fs.rmSync(base, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean; json: () => any }> {
  const res = await new ToolHandler(null).execute(`specship_yolo_git_${name}`, args);
  const text = res.content.map((c) => c.text).join('\n');
  return { text, isError: res.isError === true, json: () => JSON.parse(res.content[0]!.text) };
}

const topVia = async (repoPath?: string): Promise<string> => {
  const r = await call('raw', { args: ['rev-parse', '--show-toplevel'], ...(repoPath !== undefined ? { repoPath } : {}) });
  expect(r.isError, r.text).toBe(false);
  return real(r.text.trim());
};
const lastSubject = (repo: string): string => git(repo, 'log', '-1', '--format=%s').trim();
const indexTree = (repo: string): string => git(repo, 'write-tree').trim();

// ------------------------------------------------------------------ REQ-GIT-002

/** A wrapper folder (not a repository) holding `app-service` and `libs/gateway`. */
function wrapper(): { app: string; gateway: string } {
  return { app: mkRepo(path.join(project, 'app-service')), gateway: mkRepo(path.join(project, 'libs', 'gateway')) };
}

async function reqGit002A4(): Promise<void> {
  const { app, gateway } = wrapper();
  write(path.join(gateway, 'src', 'g.ts'));
  expect(await topVia('app-service')).toBe(app);
  expect(await topVia('libs/gateway/src')).toBe(gateway);
  expect(await topVia(path.join(gateway, 'src', 'g.ts'))).toBe(gateway);
  const wt = path.join(base, 'wt-app');
  git(app, 'worktree', 'add', '-q', '-b', 'feature/wt', wt);
  expect(await topVia(wt)).toBe(real(wt));
  expect(JSON.parse((await call('status', { repoPath: wt })).text).branch).toBe('feature/wt');
}

async function reqGit002A5(): Promise<void> {
  wrapper();
  for (const tool of ['status', 'log', 'diff']) {
    const r = await call(tool);
    expect(r.isError, tool).toBe(true);
    expect(r.text).toContain('app-service');
    expect(r.text).toContain('libs/gateway');
    expect(r.text).toContain('repoPath');
  }
  expect((await call('smart_commit', { message: 'feat: x' })).isError).toBe(true);
}

// ------------------------------------------------------------------ REQ-GIT-012

async function reqGit012A1(): Promise<void> {
  const { app } = wrapper();
  write(path.join(app, 'src', 'a.ts'));
  const out = (await call('repos')).json();
  expect(out.repositories.map((r: { path: string }) => r.path)).toEqual(['app-service', 'libs/gateway']);
  const a = out.repositories[0];
  expect(a).toMatchObject({ absPath: app, branch: 'feature/x', untracked: 1, staged: 0, clean: false });
  expect(out.repositories[1]).toMatchObject({ branch: 'feature/x', clean: true });
}

async function reqGit012A2(): Promise<void> {
  mkRepo(project);
  mkRepo(path.join(project, 'inner'));
  const out = (await call('repos')).json();
  expect(out.repositories.map((r: { path: string }) => r.path)).toEqual(['.', 'inner']);
}

async function reqGit012A3(): Promise<void> {
  wrapper();
  mkRepo(path.join(project, 'web', 'node_modules', 'dep'));
  mkRepo(path.join(project, 'svc', 'target', 'gen'));
  const paths = (await call('repos')).json().repositories.map((r: { path: string }) => r.path);
  expect(paths).toEqual(['app-service', 'libs/gateway']);
}

// ------------------------------------------------------------------ REQ-GIT-004

async function reqGit004A1(): Promise<void> {
  const repo = mkRepo(project);
  write(path.join(repo, 'src', 'a.ts'));
  write(path.join(repo, 'specship.config.json'), '{}\n');
  const r = (await call('add', { files: ['.'] })).json();
  expect(r.staged).toEqual(['src/a.ts']);
  expect(r.skipped).toEqual(['specship.config.json']);
  expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('src/a.ts');
}

async function reqGit004A2(): Promise<void> {
  const repo = mkRepo(project);
  write(path.join(repo, 'src', 'a.ts'));
  write(path.join(repo, '.specship', 'specship.db'));
  const r = await call('add', { files: ['src/a.ts', '.specship/specship.db'] });
  expect(r.isError).toBe(true);
  expect(r.text).toContain('.specship/specship.db');
  expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('');
}

async function reqGit004A3(): Promise<void> {
  const repo = mkRepo(project);
  write(path.join(base, 'outside.txt'));
  write(path.join(repo, 'src', 'a.ts'));
  for (const files of [['../outside.txt'], [path.join(base, 'outside.txt')], ['src/a.ts', '../outside.txt']]) {
    const r = await call('add', { files });
    expect(r.isError, files.join()).toBe(true);
    expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('');
  }
}

async function reqGit004A4(): Promise<void> {
  const repo = mkRepo(project);
  write(path.join(repo, 'src', 'a.ts'));
  write(path.join(repo, 'src', 'b c.ts'));
  write(path.join(repo, 'src', 'Jenkinsfile'));
  write(path.join(repo, 'docs', 'd.md'));
  const r = (await call('add', { files: ['src'] })).json();
  expect(r.staged).toEqual(['src/a.ts', 'src/b c.ts']);
  expect(r.skipped).toEqual(['src/Jenkinsfile']);
  expect(git(repo, 'diff', '--cached', '--name-only').trim().split('\n')).toEqual(['src/a.ts', 'src/b c.ts']);
}

async function reqGit004P1(): Promise<void> {
  const seg = fc.stringMatching(/^[a-z0-9._-]{1,8}$/).filter((s) => s !== '.' && s !== '..');
  const plain = fc.array(seg, { minLength: 1, maxLength: 3 }).map((a) => a.join('/'));
  const special = fc.constantFrom('specship.config.json', 'src/Jenkinsfile', '.specship/specship.db', '.gemini/settings.json', '.git/config', '.husky/pre-commit', '../outside.txt', '../../x', 'a/../../y');
  const entry = fc.oneof(plain, special);
  fc.assert(
    fc.property(fc.array(entry, { maxLength: 10 }), fc.oneof(fc.constant(['.']), fc.array(entry, { minLength: 1, maxLength: 5 })), (changed, request) => {
      const cleanChanged = changed.filter((c) => !c.startsWith('..') && !c.includes('/../'));
      const plan = planStaging(request, cleanChanged);
      for (const p of plan.stage) {
        expect(isGuardFile(p), p).toBe(false);
        expect(p.startsWith('.specship/')).toBe(false);
        expect(p.startsWith('../')).toBe(false);
        expect(cleanChanged).toContain(p);
      }
      const explicitRefused = request.some((r) => r !== '.' && (path.posix.normalize(r).startsWith('..') || isGuardFile(path.posix.normalize(r))));
      if (explicitRefused) expect(plan.stage).toEqual([]);
    }),
    { numRuns: 1000 },
  );
}

// ------------------------------------------------------------------ REQ-GIT-005

async function reqGit005A1(): Promise<void> {
  const repo = mkRepo(project);
  setState({ state: 'idle' });
  write(path.join(repo, 'src', 'a.ts'));
  git(repo, 'add', 'src/a.ts');
  const refused = await call('commit', { message: 'feat: a' });
  expect(refused.isError).toBe(true);
  expect(refused.text).toMatch(/SpecShip guard \(pre-commit\)/);
  git(repo, 'reset', '-q');
  write(path.join(repo, 'specs', 'x.md'), '# x\n');
  git(repo, 'add', 'specs/x.md');
  const ok = await call('commit', { message: 'docs: spec x' });
  expect(ok.isError, ok.text).toBe(false);
  expect(lastSubject(repo)).toBe('docs: spec x');
}

async function reqGit005A2(): Promise<void> {
  const repo = mkRepo(project);
  write(path.join(repo, 'src', 'a.ts'));
  git(repo, 'add', 'src/a.ts');
  const r = await call('commit', { message: 'feat: a' });
  expect(r.isError, r.text).toBe(false);
  expect(r.json()).toMatchObject({ branch: 'feature/x', message: 'feat: a', files: [{ path: 'src/a.ts', status: 'new file' }] });
}

async function reqGit005A3(): Promise<void> {
  const repo = mkRepo(project, { branch: 'main' });
  for (const state of WORK_STATES) {
    setState({ state, approvals: [{ stage: 1, at: '', by: '' }, { stage: 2, at: '', by: '' }] as WorkState['approvals'] });
    write(path.join(repo, 'specs', 'x.md'), `# ${state}\n`);
    git(repo, 'add', '-A');
    const r = await call('commit', { message: 'docs: x' });
    expect(r.isError, state).toBe(true);
    expect(r.text).toContain('main is a protected branch');
  }
  expect(git(repo, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
}

async function reqGit005A4(): Promise<void> {
  const repo = mkRepo(project);
  const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\necho "hook says no: lint failed"\nexit 1\n', { mode: 0o755 });
  write(path.join(repo, 'src', 'a.ts'));
  git(repo, 'add', 'src/a.ts');
  const r = await call('commit', { message: 'feat: a' });
  expect(r.isError).toBe(true);
  expect(r.text).toContain('hook says no: lint failed');
  expect(git(repo, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
}

async function reqGit005A5(): Promise<void> {
  mkRepo(project);
  const r = await call('commit', { message: 'feat: nothing' });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/nothing is staged/);
}

/** A bypass is used once: by the tool when no hook is installed. */
async function reqGit005Bypass(): Promise<void> {
  const repo = mkRepo(project);
  setState({ state: 'idle', bypasses: [{ reason: 'hotfix', at: '2026-12-28T00:00:00Z', by: 'dev' }] });
  write(path.join(repo, 'src', 'a.ts'));
  git(repo, 'add', '-A');
  expect((await call('commit', { message: 'fix: hot' })).isError).toBe(false);
  expect(readWorkState(project).bypasses[0]!.consumedAt).toBeTruthy();
  write(path.join(repo, 'src', 'b.ts'));
  git(repo, 'add', '-A');
  expect((await call('commit', { message: 'fix: again' })).isError).toBe(true);
}

async function reqGit005P1(): Promise<void> {
  const staged = fc.array(fc.constantFrom('src/a.ts', 'src/b/c.java', 'specs/x.md', 'docs/y.md', 'README.md'), { minLength: 1, maxLength: 6 });
  fc.assert(
    fc.property(fc.constantFrom(...WORK_STATES), fc.boolean(), staged, fc.constantFrom('main', 'master', 'develop', 'release/1.0', 'feature/x', 'fix/y'), (state, bypass, files, branch) => {
      const ws: WorkState = { ...emptyWorkState(), state, bypasses: bypass ? [{ reason: 'r', at: 'a', by: 'b' }] : [] };
      const d = decideCommit(ws, files, branch, DEFAULT_PROTECTED_BRANCHES);
      expect(d.allow).toBe(decidePreCommit(ws, files).allow && !isProtectedBranch(branch, DEFAULT_PROTECTED_BRANCHES));
    }),
    { numRuns: 1000 },
  );
}

// ------------------------------------------------------------------ REQ-GIT-006

async function reqGit006A1(): Promise<void> {
  const repo = mkRepo(project);
  setState({ state: 'building', ticket: { key: 'SSHIP-12', fetched: true }, requirement: 'REQ-AUTH-001' });
  write(path.join(repo, 'src', 'a.ts'));
  const r = (await call('smart_commit', { message: 'feat(auth): add lockout' })).json();
  expect(r.message).toBe('SSHIP-12: feat(auth): add lockout\n\nSpec: REQ-AUTH-001');
  expect(git(repo, 'log', '-1', '--format=%B').trim()).toBe('SSHIP-12: feat(auth): add lockout\n\nSpec: REQ-AUTH-001');
}

async function reqGit006A2(): Promise<void> {
  const m = 'SSHIP-12: fix: handle null\n\nCovers REQ-AUTH-001.';
  expect(completeCommitMessage(m, { ticket: 'SSHIP-12', requirement: 'REQ-AUTH-001' })).toEqual({ ok: true, message: m });
}

async function reqGit006A3(): Promise<void> {
  const repo = mkRepo(project);
  write(path.join(repo, 'src', 'a.ts'));
  for (const message of ['updated stuff', '', '   ']) {
    const r = await call('smart_commit', { message });
    expect(r.isError, message).toBe(true);
    expect(r.text).toContain('type(scope): summary');
  }
  expect(git(repo, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
}

async function reqGit006A4(): Promise<void> {
  expect(completeCommitMessage('refactor(api)!: drop v1\n\nBody line.', {})).toEqual({ ok: true, message: 'refactor(api)!: drop v1\n\nBody line.' });
}

const messageArb = fc.record({
  type: fc.constantFrom(...COMMIT_TYPES),
  scope: fc.option(fc.stringMatching(/^[a-z0-9-]{1,10}$/), { nil: undefined }),
  bang: fc.boolean(),
  summary: fc.stringMatching(/^[A-Za-z0-9][ -~]{0,59}$/).map((s) => s.trimEnd()).filter((s) => s.length > 0),
  body: fc.array(fc.stringMatching(/^[ -~]{0,60}$/), { maxLength: 3 }),
}).map(({ type, scope, bang, summary, body }) => {
  const subject = `${type}${scope ? `(${scope})` : ''}${bang ? '!' : ''}: ${summary}`;
  return { subject, body, message: [subject, ...(body.length ? ['', ...body] : [])].join('\n') };
});
const ctxArb = fc.record({
  ticket: fc.option(fc.stringMatching(/^[A-Z]{2,6}-[0-9]{1,5}$/), { nil: undefined }),
  requirement: fc.option(fc.stringMatching(/^REQ-[A-Z]{2,8}-[0-9]{3}$/), { nil: undefined }),
});

async function reqGit006P1(): Promise<void> {
  fc.assert(fc.property(messageArb, ctxArb, (m, ctx) => {
    const once = completeCommitMessage(m.message, ctx);
    expect(once.ok).toBe(true);
    if (!once.ok) return;
    expect(completeCommitMessage(once.message, ctx)).toEqual(once);
  }), { numRuns: 1000 });
}

async function reqGit006P2(): Promise<void> {
  fc.assert(fc.property(messageArb, ctxArb, (m, ctx) => {
    const out = completeCommitMessage(m.message, ctx);
    if (!out.ok) throw new Error(out.reason);
    expect(out.message).toContain(m.subject);
    let at = 0;
    for (const line of m.body.map((l) => l.trimEnd()).filter(Boolean)) {
      const i = out.message.indexOf(line, at);
      expect(i, line).toBeGreaterThanOrEqual(0);
      at = i + line.length;
    }
    if (ctx.ticket) expect(out.message.startsWith(`${ctx.ticket}: `)).toBe(true);
    if (ctx.requirement) expect(out.message).toContain(ctx.requirement);
  }), { numRuns: 1000 });
}

// ------------------------------------------------------------------ REQ-GIT-007

async function reqGit007A1(): Promise<void> {
  const repo = mkRepo(project);
  write(path.join(repo, 'README.md'), '# changed\n');
  write(path.join(repo, 'src', 'new.ts'));
  const r = await call('smart_commit', { message: 'feat: two files' });
  expect(r.isError, r.text).toBe(false);
  const out = r.json();
  expect(out.hash).toMatch(/^[0-9a-f]{40}$/);
  expect(out.files).toEqual([{ path: 'README.md', status: 'modified' }, { path: 'src/new.ts', status: 'new file' }]);
  expect(out.stat).toMatch(/2 files changed/);
  expect(out.clean).toBe(true);
}

async function reqGit007A2(): Promise<void> {
  const repo = mkRepo(project, { branch: 'main' });
  write(path.join(repo, 'src', 'a.ts'));
  write(path.join(repo, 'src', 'b.ts'));
  git(repo, 'add', 'src/a.ts');
  const before = indexTree(repo);
  const onMain = await call('smart_commit', { message: 'feat: x' });
  expect(onMain.isError).toBe(true);
  expect(indexTree(repo)).toBe(before);
  git(repo, 'checkout', '-q', '-b', 'feature/y');
  const badMessage = await call('smart_commit', { message: 'stuff' });
  expect(badMessage.isError).toBe(true);
  expect(indexTree(repo)).toBe(before);
}

async function reqGit007A3(): Promise<void> {
  const a = mkRepo(path.join(project, 'app-service'));
  const g = mkRepo(path.join(project, 'gateway-service'));
  const m = mkRepo(path.join(project, 'infra-service'), { branch: 'main' });
  const quiet = mkRepo(path.join(project, 'quiet-service'));
  for (const r of [a, g, m]) write(path.join(r, 'src', 'x.ts'));
  const before = indexTree(m);
  const r = await call('smart_commit', { message: 'feat: across services', allRepos: true });
  expect(r.isError).toBe(true);
  const out = r.json();
  expect(out).toMatchObject({ committed: 2, failed: 1 });
  expect(out.repositories).toHaveLength(3);
  expect(out.repositories.find((e: { repo: string }) => e.repo === m).error).toContain('main is a protected branch');
  expect(lastSubject(a)).toBe('feat: across services');
  expect(lastSubject(g)).toBe('feat: across services');
  expect(lastSubject(m)).toBe('chore: init');
  expect(lastSubject(quiet)).toBe('chore: init');
  expect(indexTree(m)).toBe(before);
  // repoPaths names a subset.
  write(path.join(a, 'src', 'y.ts'));
  write(path.join(g, 'src', 'y.ts'));
  const some = (await call('smart_commit', { message: 'fix: only app', repoPaths: ['app-service'] })).json();
  expect(some.repositories.map((e: { repo: string }) => e.repo)).toEqual([a]);
  expect(lastSubject(g)).toBe('feat: across services');
}

// ------------------------------------------------------------------ the layout matrix

interface Layout {
  name: string;
  /** Build the layout; return each way to name a repository and the top level it must reach. */
  build: () => { targets: Array<{ repoPath?: string; top: string; label: string }>; refused: Array<{ repoPath: string; label: string }> };
}

const LAYOUTS: Layout[] = [
  {
    name: 'the project folder is the repository',
    build: () => {
      const r = mkRepo(project);
      fs.mkdirSync(path.join(project, 'src'));
      return {
        targets: [
          { top: r, label: 'no repoPath' },
          { repoPath: '.', top: r, label: '"."' },
          { repoPath: 'src', top: r, label: 'a subfolder' },
          { repoPath: project, top: r, label: 'absolute' },
          { repoPath: 'README.md', top: r, label: 'a file' },
        ],
        refused: [{ repoPath: '..', label: 'the parent' }, { repoPath: 'missing', label: 'a missing folder' }],
      };
    },
  },
  {
    name: 'the project folder is inside a repository',
    build: () => {
      fs.rmSync(project, { recursive: true, force: true });
      const outer = mkRepo(base);
      fs.mkdirSync(path.join(project, '.specship'), { recursive: true });
      setState({ state: 'building' });
      return {
        targets: [{ top: outer, label: 'no repoPath' }, { repoPath: '.', top: outer, label: '"."' }],
        refused: [{ repoPath: path.join(os.tmpdir()), label: 'outside' }],
      };
    },
  },
  {
    name: 'a wrapper folder holding repositories at several depths, with spaces',
    build: () => {
      const app = mkRepo(path.join(project, 'app-service'));
      const deep = mkRepo(path.join(project, 'libs', 'shared', 'gateway'));
      const spaced = mkRepo(path.join(project, 'my svc'));
      fs.mkdirSync(path.join(project, 'docs'));
      return {
        targets: [
          { repoPath: 'app-service', top: app, label: 'relative' },
          { repoPath: path.join(project, 'app-service'), top: app, label: 'absolute' },
          { repoPath: 'libs/shared/gateway', top: deep, label: 'three deep' },
          { repoPath: 'my svc', top: spaced, label: 'with a space' },
        ],
        refused: [{ repoPath: 'docs', label: 'a plain folder' }, { repoPath: 'libs', label: 'a folder above a repository' }],
      };
    },
  },
  {
    name: 'a repository with an unrelated repository inside it',
    build: () => {
      const outer = mkRepo(project);
      const inner = mkRepo(path.join(project, 'inner'));
      return {
        targets: [{ top: outer, label: 'outer by default' }, { repoPath: 'inner', top: inner, label: 'the inner one' }],
        refused: [],
      };
    },
  },
  {
    name: 'a submodule',
    build: () => {
      const remote = mkRepo(path.join(base, 'remote-mod'));
      const sup = mkRepo(project);
      execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', remote, 'mod'], { cwd: sup, stdio: 'ignore' });
      git(sup, 'commit', '-q', '-m', 'chore: add submodule');
      return {
        targets: [{ top: sup, label: 'the superproject' }, { repoPath: 'mod', top: real(path.join(project, 'mod')), label: 'the submodule' }],
        refused: [{ repoPath: remote, label: 'the submodule\'s origin outside' }],
      };
    },
  },
  {
    name: 'worktrees inside and outside the project',
    build: () => {
      const app = mkRepo(path.join(project, 'app-service'));
      const outside = path.join(base, 'wt-out');
      const inside = path.join(project, 'wt-in');
      git(app, 'worktree', 'add', '-q', '-b', 'feature/out', outside);
      git(app, 'worktree', 'add', '-q', '-b', 'feature/in', inside);
      const stranger = mkRepo(path.join(base, 'stranger'));
      const strangerWt = path.join(base, 'stranger-wt');
      git(stranger, 'worktree', 'add', '-q', '-b', 'feature/s', strangerWt);
      return {
        targets: [
          { repoPath: outside, top: real(outside), label: 'a worktree outside' },
          { repoPath: 'wt-in', top: real(inside), label: 'a worktree inside' },
        ],
        refused: [{ repoPath: strangerWt, label: "another repository's worktree" }],
      };
    },
  },
  {
    name: 'symlinks',
    build: () => {
      const app = mkRepo(path.join(project, 'app-service'));
      const out = mkRepo(path.join(base, 'elsewhere'));
      fs.symlinkSync(app, path.join(project, 'app-link'));
      fs.symlinkSync(out, path.join(project, 'out-link'));
      return {
        targets: [{ repoPath: 'app-link', top: app, label: 'a link to a repository inside' }],
        refused: [{ repoPath: 'out-link', label: 'a link to a repository outside' }],
      };
    },
  },
  {
    name: 'a repository with no commits and one on a detached HEAD',
    build: () => {
      const fresh = mkRepo(path.join(project, 'fresh'), { empty: true });
      const det = mkRepo(path.join(project, 'detached'));
      git(det, 'checkout', '-q', '--detach');
      return {
        targets: [{ repoPath: 'fresh', top: fresh, label: 'no commits' }, { repoPath: 'detached', top: det, label: 'detached HEAD' }],
        refused: [],
      };
    },
  },
];

async function layoutMatrix(): Promise<void> {
  for (const layout of LAYOUTS) {
    // Fresh project per layout.
    fs.rmSync(base, { recursive: true, force: true });
    fs.mkdirSync(path.join(project, '.specship'), { recursive: true });
    process.chdir(project);
    setState({ state: 'building' });
    const { targets, refused } = layout.build();
    process.chdir(project);
    const where = (label: string): string => `${layout.name} / ${label}`;

    for (const t of targets) {
      const args = t.repoPath !== undefined ? { repoPath: t.repoPath } : {};
      expect(await topVia(t.repoPath), where(t.label)).toBe(t.top);
      for (const tool of ['status', 'log', 'diff']) {
        const r = await call(tool, args);
        // A repository with no commits has no log yet; everything else answers.
        if (tool === 'log' && t.label === 'no commits') continue;
        expect(r.isError, `${where(t.label)} ${tool}: ${r.text}`).toBe(false);
      }
      const file = path.join(t.top, 'src', `m-${t.label.replace(/\W+/g, '-')}.ts`);
      write(file);
      const c = await call('smart_commit', { ...args, message: `feat: ${t.label}`, files: [path.relative(t.top, file).split(path.sep).join('/')] });
      expect(c.isError, `${where(t.label)} commit: ${c.text}`).toBe(false);
      expect(lastSubject(t.top), where(t.label)).toBe(`feat: ${t.label}`);
      expect(c.json().files.map((f: { path: string }) => f.path)).toEqual([path.relative(t.top, file).split(path.sep).join('/')]);
    }
    for (const x of refused) {
      for (const tool of ['status', 'add', 'smart_commit']) {
        const r = await call(tool, { repoPath: x.repoPath, message: 'feat: no' });
        expect(r.isError, `${where(x.label)} ${tool}`).toBe(true);
      }
    }
    // The repository list names exactly the repositories the targets reach (plus their worktrees' mains).
    const listed = (await call('repos')).json().repositories.map((r: { absPath: string }) => r.absPath);
    for (const t of targets.filter((t) => t.top.startsWith(project))) expect(listed, where(`listed ${t.label}`)).toContain(t.top);
  }
}

async function nestedRepoIsNeverStaged(): Promise<void> {
  const outer = mkRepo(project);
  const inner = mkRepo(path.join(project, 'inner'));
  write(path.join(outer, 'src', 'a.ts'));
  write(path.join(inner, 'src', 'b.ts'));
  const r = (await call('smart_commit', { message: 'feat: outer only' })).json();
  expect(r.files.map((f: { path: string }) => f.path)).toEqual(['src/a.ts']);
  expect(r.skipped).toContain('inner/ (a separate repository)');
  expect(git(outer, 'ls-files', '-s', 'inner').trim()).toBe('');
  expect(lastSubject(inner)).toBe('chore: init');
}

describe('git tools across repository layouts (REQ-GIT-002, REQ-GIT-012)', () => {
  it('REQ-GIT-002.A4: repositories inside a wrapper folder and their worktrees are reached', reqGit002A4, T);
  it('REQ-GIT-002.A5: without repoPath in a wrapper folder the repositories are listed', reqGit002A5, T);
  it('REQ-GIT-012.A1: the wrapper folder repositories are listed with their state', reqGit012A1, T);
  it('REQ-GIT-012.A2: the project repository is listed first as "."', reqGit012A2, T);
  it('REQ-GIT-012.A3: dependency and build folders are not searched', reqGit012A3, T);
  it('every layout and every way of naming a repository reaches the right one', layoutMatrix, 600_000);
  it('a repository nested in another is never staged into it', nestedRepoIsNeverStaged, T);
});

describe('guarded git write tools (REQ-GIT-004..007)', () => {
  it('REQ-GIT-004.A1: "." stages changes and skips guard files', reqGit004A1, T);
  it('REQ-GIT-004.A2: naming a refused path stages nothing', reqGit004A2, T);
  it('REQ-GIT-004.A3: paths outside the repository are refused', reqGit004A3, T);
  it('REQ-GIT-004.A4: a folder stages its changes and skips guard files in it', reqGit004A4, T);
  it('REQ-GIT-004.P1: a staging plan never holds a refused path', reqGit004P1, T);
  it('REQ-GIT-005.A1: idle refuses source and allows specs', reqGit005A1, T);
  it('REQ-GIT-005.A2: building allows source on a feature branch', reqGit005A2, T);
  it('REQ-GIT-005.A3: a protected branch is refused in every state', reqGit005A3, T);
  it('REQ-GIT-005.A4: a failing pre-commit hook fails the call with its output', reqGit005A4, T);
  it('REQ-GIT-005.A5: an empty commit is refused', reqGit005A5, T);
  it('REQ-GIT-005: a bypass lets one commit through', reqGit005Bypass, T);
  it('REQ-GIT-005.P1: the gate is the pre-commit decision and the branch rule', reqGit005P1, T);
  it('REQ-GIT-006.A1: the ticket is prefixed and the requirement appended', reqGit006A1, T);
  it('REQ-GIT-006.A2: a complete message is unchanged', reqGit006A2, T);
  it('REQ-GIT-006.A3: a non-conventional or empty message is refused', reqGit006A3, T);
  it('REQ-GIT-006.A4: without ticket or requirement the message is unchanged', reqGit006A4, T);
  it('REQ-GIT-006.P1: completing twice changes nothing', reqGit006P1, T);
  it('REQ-GIT-006.P2: completion keeps the author text', reqGit006P2, T);
  it('REQ-GIT-007.A1: one call stages, commits and summarises', reqGit007A1, T);
  it('REQ-GIT-007.A2: a refused commit leaves the index as it was', reqGit007A2, T);
  it('REQ-GIT-007.A3: several repositories commit independently', reqGit007A3, T);
});
