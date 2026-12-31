/**
 * What the god git tools may do (GIT-DOC). One module for every git policy
 * decision, so the feature adds few files to the published package
 * (REQ-SLIM-001.A2's file budget).
 *
 * - Repository scope (REQ-GIT-002): any repository inside the project folder,
 *   the repository holding it, or a worktree of either. The project folder may
 *   be a plain folder holding several repositories (REQ-GIT-012).
 * - Staging, commit gate and messages (REQ-GIT-004..006).
 * - Branch rules (REQ-GIT-009): the protected branches come from the `git`
 *   section of `specship.config.json`, a guard file the agent cannot edit.
 * - The raw allowlist (REQ-GIT-003): the first argument must be a read-only
 *   subcommand, so global options and write subcommands are refused by
 *   construction; options that write files, run programs or read outside the
 *   repository are refused anywhere; `branch` is held to its listing form.
 */

import * as fs from 'fs';
import * as path from 'path';
import { runGit } from './run';
import { isGuardFile } from '../guard/guardrails';
import { decidePreCommit } from '../guard/git-guard';
import type { WorkState } from '../guard/work-state';

// ---------------------------------------------------------------- REQ-GIT-002

export type RepoScope = { ok: true; path: string } | { ok: false; path: string; reason: string };

const same = (a: string, b: string): boolean =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

/** True when `p` is `dir` or inside it. */
export function isInsideOrSame(p: string, dir: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Pure decision (REQ-GIT-002.P1). A repository is identified by its git
 * folder — the one its worktrees share — so a worktree anywhere belongs to the
 * project exactly when its main repository does. Accepted when that folder is
 * inside the project folder (the project may be a plain folder holding
 * several repositories), or is the git folder of the repository that holds the
 * project. Callers pass paths with symlinks already resolved.
 */
export function decideRepoScope(project: string, projectGitDir: string | null, repoGitDir: string | null): boolean {
  if (!repoGitDir) return false;
  if (isInsideOrSame(repoGitDir, project)) return true;
  return projectGitDir !== null && same(path.resolve(repoGitDir), path.resolve(projectGitDir));
}

const real = (p: string): string => {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
};

/** The top level and shared git folder of the repository holding `dir`, or null. */
export async function repoOf(dir: string): Promise<{ top: string; gitDir: string } | null> {
  const r = await runGit(dir, ['rev-parse', '--show-toplevel', '--git-common-dir']);
  if (r.code !== 0) return null;
  const [top, common] = r.stdout.split(/\r?\n/).map((l) => l.trim());
  if (!top || !common) return null;
  // --git-common-dir may be relative to the directory git ran in.
  return { top: real(top), gitDir: real(path.resolve(dir, common)) };
}

/**
 * The repository holding `projectRoot` and its worktree roots, symlinks
 * resolved, or null when the project folder is not inside a repository. The
 * build and service tools scope folders with it (REQ-BUILD-001).
 */
export async function projectRepos(projectRoot: string): Promise<{ root: string; worktrees: string[] } | null> {
  const top = await runGit(projectRoot, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return null;
  const root = real(top.stdout.trim());
  const list = await runGit(root, ['worktree', 'list', '--porcelain']);
  const worktrees = list.code === 0
    ? list.stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => real(l.slice('worktree '.length)))
    : [];
  return { root, worktrees };
}

/**
 * Resolve a tool's `repoPath` (REQ-GIT-002): relative to the project folder,
 * symlinks followed, then the repository holding it, accepted by
 * `decideRepoScope`. The result is that repository's top level.
 */
export async function scopeRepo(projectRoot: string, repoPath: unknown): Promise<RepoScope> {
  if (repoPath !== undefined && repoPath !== null && typeof repoPath !== 'string') {
    return { ok: false, path: String(repoPath), reason: 'repoPath must be a string.' };
  }
  const project = real(projectRoot);
  const given = typeof repoPath === 'string' && repoPath.trim() !== '' ? repoPath.trim() : undefined;
  const candidate = given === undefined ? project : real(path.resolve(project, given));
  if (given !== undefined && !fs.existsSync(candidate)) {
    return { ok: false, path: candidate, reason: `${candidate} does not exist.` };
  }
  // A file names the repository that holds it.
  const dir = given !== undefined && !fs.statSync(candidate).isDirectory() ? path.dirname(candidate) : candidate;
  const repo = await repoOf(dir);
  if (!repo) {
    if (given !== undefined) return { ok: false, path: candidate, reason: `${candidate} is not inside a git repository.` };
    const found = await findRepos(project);
    const names = found.repos.map((r) => r.path);
    return {
      ok: false,
      path: project,
      reason: names.length === 0
        ? `Not a git repository: ${project}, and it holds no git repositories.`
        : `${project} is not a git repository itself; it holds ${names.length} (${names.slice(0, 20).join(', ')}${names.length > 20 ? ', …' : ''}). Pass one as repoPath, e.g. repoPath: "${names[0]}".`,
    };
  }
  const projectRepo = given === undefined ? repo : await repoOf(project);
  if (decideRepoScope(project, projectRepo?.gitDir ?? null, repo.gitDir)) return { ok: true, path: repo.top };
  return {
    ok: false,
    path: candidate,
    reason: `${candidate} is not in one of this project's repositories or their worktrees; the git tools act only on those.`,
  };
}

// ---------------------------------------------------------------- REQ-GIT-012

/** Folders never searched for repositories: dependencies and build output. */
export const REPO_SEARCH_SKIP: readonly string[] = Object.freeze([
  'node_modules', 'dist', 'build', 'target', 'out', 'vendor', 'bin', 'obj', '__pycache__', 'venv',
]);
export const REPO_SEARCH_DEPTH = 4;
export const MAX_REPOS = 100;

export interface FoundRepo {
  /** Relative to the project folder, POSIX separators; "." for the project itself. */
  path: string;
  /** Absolute top level, to pass as repoPath. */
  absPath: string;
}

/**
 * The project's repositories (REQ-GIT-012): the one holding the project
 * folder, if any, then every folder with a `.git` entry up to
 * REPO_SEARCH_DEPTH folders below it, in sorted order.
 */
export async function findRepos(projectRoot: string): Promise<{ repos: FoundRepo[]; truncated: boolean }> {
  const project = real(projectRoot);
  const repos: FoundRepo[] = [];
  const seen = new Set<string>();
  const add = (abs: string): void => {
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) return;
    seen.add(key);
    const rel = path.relative(project, abs).split(path.sep).join('/');
    repos.push({ path: rel === '' ? '.' : rel, absPath: abs });
  };
  const own = await repoOf(project);
  if (own) add(own.top);
  let truncated = false;
  let count = 0;
  const walkInto = (collect: (abs: string) => void): void => walk(project, 1, collect);
  const walk = (dir: string, depth: number, collect: (abs: string) => void): void => {
    if (truncated || depth > REPO_SEARCH_DEPTH) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || REPO_SEARCH_SKIP.includes(e.name)) continue;
      const child = path.join(dir, e.name);
      if (fs.existsSync(path.join(child, '.git'))) {
        if (count >= MAX_REPOS) { truncated = true; return; }
        count++;
        collect(real(child));
      }
      walk(child, depth + 1, collect);
    }
  };
  const candidates: string[] = [];
  const collect = (abs: string): void => { candidates.push(abs); };
  walkInto(collect);
  // Only repositories the git tools may act on (REQ-GIT-002): a folder whose
  // `.git` file points at a repository outside the project is left out.
  for (const abs of candidates) {
    const r = await repoOf(abs);
    if (r && decideRepoScope(project, own?.gitDir ?? null, r.gitDir)) add(r.top);
  }
  return { repos, truncated };
}

// ---------------------------------------------------------------- REQ-GIT-003

export const RAW_SUBCOMMANDS = [
  'log', 'show', 'diff', 'blame', 'status', 'rev-parse', 'ls-files',
  'merge-base', 'describe', 'shortlog', 'cat-file', 'branch',
  // REQ-SHELL-008: read-only forms only, checked below.
  'grep', 'reflog', 'remote', 'tag', 'worktree',
] as const;

/** `tag` options that only list (REQ-SHELL-008); those in TAG_VALUE_OPTIONS take a value. */
const TAG_LIST_OPTIONS = ['-l', '--list', '--contains', '--no-contains', '--points-at', '--merged', '--no-merged', '--sort', '--format', '--column', '--no-column', '-i', '--ignore-case'];
const TAG_VALUE_OPTIONS = ['--contains', '--no-contains', '--points-at', '--merged', '--no-merged', '--sort', '--format'];

/** Refused anywhere, alone or as `option=value`. */
export const RAW_REFUSED_OPTIONS = [
  '--output', '--upload-pack', '--receive-pack', '--exec', '--ext-diff',
  '--no-index', '--contents',
] as const;

/** The only options `branch` may take; a name needs `--list`. */
export const BRANCH_READ_OPTIONS = ['--list', '-a', '-r', '-v', '--show-current'] as const;

/** Subcommands that could run an external diff or textconv program. */
const NO_EXTERNAL = new Set(['diff', 'show', 'log']);

export type RawDecision = { allow: true; args: string[] } | { allow: false; reason: string };

const refuse = (reason: string): RawDecision => ({ allow: false, reason: `Refused: ${reason}` });

export function decideRawArgs(input: unknown): RawDecision {
  if (!Array.isArray(input) || input.length === 0) return refuse('args must be a non-empty list of git arguments.');
  if (!input.every((a) => typeof a === 'string')) return refuse('every argument must be a string.');
  const args = input as string[];
  if (args.some((a) => /[\0\r\n]/.test(a))) return refuse('an argument contains a control character.');

  const first = args[0]!;
  if (!(RAW_SUBCOMMANDS as readonly string[]).includes(first)) {
    return refuse(
      `"${first}" is not an allowed read-only git subcommand (${RAW_SUBCOMMANDS.join(', ')}). ` +
      'Options before the subcommand are not accepted.',
    );
  }
  const bad = args.find((a) => (RAW_REFUSED_OPTIONS as readonly string[]).some((o) => a === o || a.startsWith(`${o}=`)));
  if (bad) return refuse(`"${bad}" writes files, runs a program or reads outside the repository.`);

  if (first === 'branch') {
    const rest = args.slice(1);
    const opt = rest.find((a) => a.startsWith('-') && !(BRANCH_READ_OPTIONS as readonly string[]).includes(a));
    if (opt) return refuse(`"branch ${opt}" changes branches; only ${BRANCH_READ_OPTIONS.join(', ')} are allowed.`);
    const name = rest.find((a) => !a.startsWith('-'));
    if (name && !rest.includes('--list')) {
      return refuse(`"branch ${name}" would create a branch; use "branch --list ${name}" to list matching branches.`);
    }
  }

  const sub = args.slice(1);
  if (first === 'grep') {
    const pager = sub.find((a) => a === '-O' || a.startsWith('-O') || a.startsWith('--open-files-in-pager') || a === '--textconv');
    if (pager) return refuse(`"grep ${pager}" runs another program.`);
  }
  if (first === 'reflog' && sub[0] !== undefined && !sub[0].startsWith('-') && !['show', 'exists'].includes(sub[0])) {
    return refuse(`"reflog ${sub[0]}" changes the reflog; only listing (reflog, reflog show) is allowed.`);
  }
  if (first === 'remote') {
    const ok = sub.length === 0 || (sub.length === 1 && (sub[0] === '-v' || sub[0] === '--verbose')) || ['show', 'get-url'].includes(sub[0]!);
    if (!ok) return refuse(`"remote ${sub.join(' ')}" changes remotes; only remote, remote -v, remote show and remote get-url are allowed.`);
  }
  if (first === 'tag') {
    let listing = sub.includes('-l') || sub.includes('--list');
    for (let i = 0; i < sub.length; i++) {
      const a = sub[i]!;
      if (a.startsWith('-')) {
        const name = a.split('=')[0]!;
        if (!TAG_LIST_OPTIONS.includes(name) && !/^-n\d*$/.test(a)) return refuse(`"tag ${a}" creates, deletes or signs tags; only listing options are allowed.`);
        if (['--contains', '--points-at', '--merged', '--no-merged', '--no-contains'].includes(name)) listing = true;
        if (TAG_VALUE_OPTIONS.includes(name) && !a.includes('=') && sub[i + 1] !== undefined && !sub[i + 1]!.startsWith('-')) i++;
        if (/^-n\d*$/.test(a)) listing = true;
      } else if (!listing) {
        return refuse(`"tag ${a}" would create a tag; use "tag -l ${a}" to list matching tags.`);
      }
    }
  }
  if (first === 'worktree' && sub[0] !== 'list') {
    return refuse(`"worktree ${sub[0] ?? ''}" changes worktrees; only "worktree list" is allowed.`);
  }

  const final = NO_EXTERNAL.has(first) ? [first, '--no-ext-diff', '--no-textconv', ...args.slice(1)] : [...args];
  return { allow: true, args: final };
}

// ---------------------------------------------------------------- REQ-SHELL-004

/**
 * A branch name the git tools may create (REQ-SHELL-004): the shape
 * `git check-ref-format --branch` accepts, kept to plain characters, and not a
 * protected branch. Null when it may be created, else the reason.
 */
export function decideBranchName(name: unknown, protectedBranches: readonly string[]): string | null {
  if (typeof name !== 'string' || name.trim() === '') return 'Refused: name must be a branch name.';
  const n = name.trim();
  if (n.length > 200 || !/^[A-Za-z0-9._/-]+$/.test(n) || n.startsWith('-') || n.startsWith('/') || n.endsWith('/')
    || n.endsWith('.') || n.endsWith('.lock') || n.includes('..') || n.includes('//') || n.split('/').some((seg) => seg.startsWith('.'))) {
    return `Refused: "${n}" is not a valid branch name; use letters, digits, ".", "_", "-" and "/" (e.g. feature/PROJ-12-login).`;
  }
  if (isProtectedBranch(n, protectedBranches)) {
    return `Refused: ${n} is a protected branch (${protectedBranches.join(', ')}); create a feature branch instead.`;
  }
  return null;
}

// ---------------------------------------------------------------- REQ-GIT-009

/** Protected branches when `specship.config.json` has no `git` section. */
export const DEFAULT_PROTECTED_BRANCHES: readonly string[] = Object.freeze(['main', 'master', 'develop', 'release/*']);

export interface GitRules {
  protectedBranches: string[];
  /** Set when the config could not be used and the defaults apply. */
  warning?: string;
}

const defaults = (warning?: string): GitRules => ({
  protectedBranches: [...DEFAULT_PROTECTED_BRANCHES],
  ...(warning ? { warning } : {}),
});

/** Read the `git` section of `<projectRoot>/specship.config.json`. */
export function loadGitRules(projectRoot: string): GitRules {
  const file = path.join(projectRoot, 'specship.config.json');
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch {
    return defaults();
  }
  let cfg: unknown;
  try {
    cfg = JSON.parse(raw);
  } catch {
    return defaults('specship.config.json is not valid JSON; using the default protected branches (main, master, develop, release/*).');
  }
  const section = (cfg && typeof cfg === 'object') ? (cfg as Record<string, unknown>).git : undefined;
  if (section === undefined) return defaults();
  const list = section && typeof section === 'object' && !Array.isArray(section)
    ? (section as Record<string, unknown>).protectedBranches
    : null;
  if (list === undefined) return defaults();
  if (!Array.isArray(list) || !list.every((b) => typeof b === 'string' && b.trim() !== '')) {
    return defaults('specship.config.json: "git" must be an object whose "protectedBranches" is a list of branch names or "prefix/*" patterns; using the default protected branches (main, master, develop, release/*).');
  }
  return { protectedBranches: list.map((b: string) => b.trim()) };
}

/** True when `branch` equals a rule or falls under a `prefix/*` rule. */
export function isProtectedBranch(branch: string, rules: readonly string[]): boolean {
  return rules.some((r) => (r.endsWith('/*') ? branch.startsWith(r.slice(0, -1)) : branch === r));
}

// ---------------------------------------------------------------- REQ-GIT-004

export interface StagingPlan {
  /** Repository-relative paths to stage. */
  stage: string[];
  /** Changed paths left unstaged because they are refused. */
  skipped: string[];
  /** Explicitly requested paths that are refused; when any, nothing is staged. */
  refused: string[];
  /** Requested paths with no change to stage. */
  unchanged: string[];
}

/** Normalise a requested path to repository-relative POSIX form, or null when it leaves the repository. */
export function repoRelative(p: string, repoRoot?: string): string | null {
  let s = p.trim().replace(/\\/g, '/');
  if (repoRoot && path.isAbsolute(p.trim())) {
    const rel = path.relative(repoRoot, p.trim());
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    s = rel.split(path.sep).join('/');
  }
  if (s.startsWith('/') || /^[A-Za-z]:/.test(s)) return null;
  const norm = path.posix.normalize(s === '' ? '.' : s).replace(/\/+$/, '');
  if (norm === '..' || norm.startsWith('../')) return null;
  return norm === '' ? '.' : norm;
}

/** Paths the git tools never stage: guard files (G7: `.specship/`, config, hooks, policies). */
export function isRefusedStagePath(p: string): boolean {
  return isGuardFile(p);
}

/**
 * Pure staging plan (REQ-GIT-004.P1). `changed` lists the repository's changed
 * paths; `request` is `["."]` or explicit paths or folders. Refused paths are
 * skipped under "." or a folder, and fail the call when named exactly.
 */
export function planStaging(request: readonly string[], changed: readonly string[], repoRoot?: string): StagingPlan {
  const plan: StagingPlan = { stage: [], skipped: [], refused: [], unchanged: [] };
  const stage = new Set<string>();
  const skipped = new Set<string>();
  for (const raw of request) {
    const req = repoRelative(raw, repoRoot);
    if (req === null) { plan.refused.push(raw); continue; }
    if (req !== '.' && isRefusedStagePath(req)) { plan.refused.push(req); continue; }
    const hits = changed.filter((c) => req === '.' || c === req || c.startsWith(`${req}/`));
    if (hits.length === 0) { plan.unchanged.push(req); continue; }
    for (const h of hits) (isRefusedStagePath(h) ? skipped : stage).add(h);
  }
  if (plan.refused.length > 0) return { ...plan, stage: [], skipped: [] };
  plan.stage = [...stage].sort();
  plan.skipped = [...skipped].sort();
  return plan;
}

// ---------------------------------------------------------------- REQ-GIT-005

export type CommitDecision = { allow: true; consumeBypass?: boolean } | { allow: false; reason: string };

/**
 * Pure commit gate (REQ-GIT-005.P1): never on a protected branch, never empty,
 * and otherwise exactly the pre-commit hook's decision (REQ-GUARD-012).
 */
export function decideCommit(
  state: WorkState,
  staged: readonly string[],
  branch: string | null,
  protectedBranches: readonly string[],
  allowGlobs: readonly string[] = [],
): CommitDecision {
  if (staged.length === 0) return { allow: false, reason: 'Refused: nothing is staged, so the commit would be empty.' };
  if (branch !== null && isProtectedBranch(branch, protectedBranches)) {
    return {
      allow: false,
      reason: `Refused: ${branch} is a protected branch (${protectedBranches.join(', ')}); commit on a feature branch: call specship_god_git_branch {action: "create", name: "<type>/<topic>"} (it switches to the branch and keeps your changes), then commit again. Protected branches come from "git.protectedBranches" in specship.config.json.`,
    };
  }
  const d = decidePreCommit(state, [...staged], allowGlobs);
  if (!d.allow) return { allow: false, reason: d.message ?? 'Refused by the pre-commit guard.' };
  return d.consumeBypass ? { allow: true, consumeBypass: true } : { allow: true };
}

// ---------------------------------------------------------------- REQ-GIT-006

export const COMMIT_TYPES: readonly string[] = Object.freeze([
  'feat', 'fix', 'docs', 'refactor', 'test', 'chore', 'perf', 'build', 'ci', 'style', 'revert',
]);
const TICKET_PREFIX = /^[A-Z][A-Z0-9]+-\d+: /;
const CONVENTIONAL = new RegExp(`^(${COMMIT_TYPES.join('|')})(\\([^()\\s]+\\))?!?: \\S`);

export type MessageResult = { ok: true; message: string } | { ok: false; reason: string };

/**
 * Check and complete a commit message (REQ-GIT-006): the subject must be
 * conventional (after any ticket prefixes); the work state's ticket is
 * prefixed and its requirement appended as a `Spec:` trailer when missing.
 * Idempotent (P1) and keeps the author's text (P2).
 */
export function completeCommitMessage(message: unknown, ctx: { ticket?: string; requirement?: string }): MessageResult {
  const text = typeof message === 'string' ? message.replace(/\r\n/g, '\n').trimEnd() : '';
  const lines = text.split('\n');
  let subject = (lines[0] ?? '').trim();
  let bare = subject;
  while (TICKET_PREFIX.test(bare)) bare = bare.replace(TICKET_PREFIX, '');
  if (!CONVENTIONAL.test(bare)) {
    return {
      ok: false,
      reason: `Refused: the commit message must start with a conventional subject, "type(scope): summary", where type is one of ${COMMIT_TYPES.join(', ')} (scope and "!" are optional). Got: "${subject || '(empty)'}".`,
    };
  }
  if (ctx.ticket && !subject.startsWith(`${ctx.ticket}: `)) subject = `${ctx.ticket}: ${subject}`;
  let out = [subject, ...lines.slice(1)].join('\n');
  if (ctx.requirement && !out.includes(ctx.requirement)) out = `${out}\n\nSpec: ${ctx.requirement}`;
  return { ok: true, message: out };
}
