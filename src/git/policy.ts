/**
 * What the yolo git tools may do (GIT-DOC). One module for every git policy
 * decision, so the feature adds few files to the published package
 * (REQ-SLIM-001.A2's file budget).
 *
 * - Repository scope (REQ-GIT-002): only the project's git top level or the top
 *   level of one of its worktrees. A subfolder, a sibling, or a symlink that
 *   leads elsewhere is refused before git runs.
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

// ---------------------------------------------------------------- REQ-GIT-002

export type RepoScope = { ok: true; path: string } | { ok: false; path: string; reason: string };

const same = (a: string, b: string): boolean =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

/**
 * Pure decision (REQ-GIT-002.P1): `candidate` (absolute, or relative to
 * `root`; absent means `root`) is accepted only when it normalises to `root`
 * or to one of `worktrees`. Callers pass paths with symlinks already resolved.
 */
export function resolveRepoPath(candidate: string | undefined, root: string, worktrees: readonly string[]): RepoScope {
  const resolved = candidate === undefined || candidate.trim() === '' ? path.resolve(root) : path.resolve(root, candidate.trim());
  if (same(resolved, path.resolve(root)) || worktrees.some((w) => same(resolved, path.resolve(w)))) {
    return { ok: true, path: resolved };
  }
  return {
    ok: false,
    path: resolved,
    reason: `${resolved} is not this project's repository or one of its worktrees; the git tools act only on those.`,
  };
}

const real = (p: string): string => {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
};

/** The git top level of `projectRoot` and its worktree roots, symlinks resolved. */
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
 * Resolve a tool's `repoPath` against the project (REQ-GIT-002): follow
 * symlinks, then apply `resolveRepoPath`. Returns an error string when the
 * project is not a git repository or the path is outside its scope.
 */
export async function scopeRepo(projectRoot: string, repoPath: unknown): Promise<RepoScope | { ok: false; path: string; reason: string }> {
  if (repoPath !== undefined && repoPath !== null && typeof repoPath !== 'string') {
    return { ok: false, path: String(repoPath), reason: 'repoPath must be a string.' };
  }
  const repos = await projectRepos(projectRoot);
  if (!repos) return { ok: false, path: projectRoot, reason: `Not a git repository: ${projectRoot}` };
  const candidate = typeof repoPath === 'string' && repoPath.trim() !== ''
    ? real(path.resolve(repos.root, repoPath.trim()))
    : undefined;
  return resolveRepoPath(candidate, repos.root, repos.worktrees);
}

// ---------------------------------------------------------------- REQ-GIT-003

export const RAW_SUBCOMMANDS = [
  'log', 'show', 'diff', 'blame', 'status', 'rev-parse', 'ls-files',
  'merge-base', 'describe', 'shortlog', 'cat-file', 'branch',
] as const;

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

  const final = NO_EXTERNAL.has(first) ? [first, '--no-ext-diff', '--no-textconv', ...args.slice(1)] : [...args];
  return { allow: true, args: final };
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
