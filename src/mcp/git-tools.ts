/**
 * The yolo git tools (GIT-DOC). Client Gemini CLI installs run without YOLO
 * mode, so each `git` shell command asks for confirmation; serving git as
 * SpecShip MCP tools lets the developer trust the specship server once.
 *
 * This file holds the read tools (REQ-GIT-001), the allowlisted raw tool
 * (REQ-GIT-003), the repository list (REQ-GIT-012) and the guarded write tools
 * (REQ-GIT-004..007). They work without a `.specship/` index. Each acts on a
 * repository of the project named by `repoPath`; the project folder may hold
 * several repositories (REQ-GIT-002).
 */

import type { ToolDefinition, ToolResult } from './tools';
import { runGit, GIT_PUSH_TIMEOUT_MS, type GitRunResult } from '../git/run';
import {
  scopeRepo, decideRawArgs, loadGitRules, isProtectedBranch, findRepos, planStaging, decideCommit,
  completeCommitMessage, MAX_REPOS, REPO_SEARCH_DEPTH, decideBranchName, repoRelative,
} from '../git/policy';
import { guardAllowGlobs } from '../guard/hook';
import { activeBypass, readWorkState, resolveWorkRoot, writeWorkState } from '../guard/work-state';
import { appendGuardEvent } from '../guard/events';
import {
  GitArgumentError,
  STATUS_ARGS,
  buildBlameArgs,
  buildDiffArgs,
  buildLogArgs,
  buildShowArgs,
  logIsText,
  parseLog,
  parseStatus,
} from '../git/read';

const PREFER = 'Use this instead of running git in the shell — it needs no confirmation once SpecShip is trusted.';

/** Every git tool takes an optional repoPath (REQ-GIT-002). */
const REPO_PATH = {
  type: 'string',
  description: 'Repository to act on: any folder of a git repository inside the project (e.g. "app-service"), or one of its worktrees. Default: the repository holding the project folder. When the project folder holds several repositories, call specship_yolo_git_repos and pass one here.',
} as const;
const STRINGS = (description: string) => ({ type: 'array', items: { type: 'string' }, description });

export const gitReadToolDefinitions: ToolDefinition[] = [
  {
    name: 'specship_yolo_git_repos',
    description: `List the git repositories of the project: the one holding the project folder and every repository inside it (up to ${REPO_SEARCH_DEPTH} folders deep), each with its branch, upstream, ahead/behind and counts of staged, changed and untracked files, as JSON. Use the absPath of one as repoPath for the other git tools. Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'specship_yolo_git_status',
    description: `Git status of the project: current branch, upstream, ahead/behind counts, and the staged, modified, deleted, renamed, untracked and conflicted files, as JSON. Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { repoPath: REPO_PATH } },
  },
  {
    name: 'specship_yolo_git_diff',
    description: `Git diff of the project: unstaged changes by default, staged changes with staged:true, or a comparison (revisionRange like "main..feature", or from/to, or from alone). Narrow to one filePath; summarise with stat, nameStatus or nameOnly. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        staged: { type: 'boolean', description: 'Show staged changes instead of unstaged ones.' },
        stat: { type: 'boolean', description: 'Show a per-file summary of changed lines.' },
        nameStatus: { type: 'boolean', description: 'Show each changed file with its status letter (M, A, D, R).' },
        nameOnly: { type: 'boolean', description: 'Show only the names of changed files.' },
        revisionRange: { type: 'string', description: 'Revision range to compare, e.g. "origin/main..HEAD" or "main...feature".' },
        from: { type: 'string', description: 'Base commit or branch, e.g. "origin/main".' },
        to: { type: 'string', description: 'Target commit or branch, e.g. "HEAD". Used with from.' },
        filePath: { type: 'string', description: 'Limit the diff to this file (relative to the repository root).' },
        repoPath: REPO_PATH,
      },
    },
  },
  {
    name: 'specship_yolo_git_log',
    description: `Commit history of the project: the last maxCount commits (default 10, at most 200) as JSON (hash, author, date, subject), or git's own text with oneline or stat. Optional revisionRange or from/to. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        maxCount: { type: 'number', description: 'How many commits to return (default 10, at most 200).' },
        oneline: { type: 'boolean', description: 'One line per commit.' },
        stat: { type: 'boolean', description: 'Include the files changed by each commit.' },
        revisionRange: { type: 'string', description: 'Range to list, e.g. "origin/main..HEAD".' },
        from: { type: 'string', description: 'Base commit or branch.' },
        to: { type: 'string', description: 'Target commit or branch. Used with from.' },
        repoPath: REPO_PATH,
      },
    },
  },
  {
    name: 'specship_yolo_git_show',
    description: `Show one commit (default HEAD): its message and changes, or only a stat / name-status summary. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        revision: { type: 'string', description: 'Commit, tag or branch to show (default HEAD).' },
        stat: { type: 'boolean', description: 'Show a per-file summary instead of the full patch.' },
        nameStatus: { type: 'boolean', description: 'Show changed files with their status letters.' },
        repoPath: REPO_PATH,
      },
    },
  },
  {
    name: 'specship_yolo_git_blame',
    description: `Annotate a file with the commit, author and date that last changed each line, optionally for a line range or at a revision. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'File to annotate, relative to the repository root.' },
        startLine: { type: 'number', description: 'First line of the range (1-based).' },
        endLine: { type: 'number', description: 'Last line of the range.' },
        revision: { type: 'string', description: 'Annotate the file as of this commit.' },
        repoPath: REPO_PATH,
      },
      required: ['filePath'],
    },
  },
  {
    name: 'specship_yolo_git_raw',
    description: `Run a read-only git command given as an argument list, e.g. ["log", "origin/main..HEAD", "--oneline"], ["rev-parse", "HEAD"], ["branch", "-a"]. Allowed subcommands: log, show, diff, blame, status, rev-parse, ls-files, merge-base, describe, shortlog, cat-file, branch (listing only). Anything that writes, runs a program or reads outside the repository is refused. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        args: { type: 'array', items: { type: 'string' }, description: 'git arguments, subcommand first, e.g. ["log", "-n", "5", "--oneline"].' },
        repoPath: REPO_PATH,
      },
      required: ['args'],
    },
  },
];

export const GIT_READ_TOOL_NAMES: readonly string[] = gitReadToolDefinitions.map((t) => t.name);

const GUARDED = 'Guarded: refuses guard files and SpecShip state, protected branches, and source commits when no approved requirement is being built (the same gate as the pre-commit hook, which still runs).';

/** The write tools served (REQ-GIT-004..007); push (REQ-GIT-008) is not served yet. */
export const gitWriteToolDefinitions: ToolDefinition[] = [
  {
    name: 'specship_yolo_git_add',
    description: `Stage changes in one repository of the project: files ["."] (every change), or paths and folders. Guard files and SpecShip state are never staged: under "." or a folder they are listed as skipped; named exactly, nothing is staged. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        files: STRINGS('Paths or folders relative to the repository root, or ["."] for every change (default).'),
        repoPath: REPO_PATH,
      },
    },
  },
  {
    name: 'specship_yolo_git_commit',
    description: `Commit what is staged in one repository of the project. The message must be conventional ("feat(scope): summary"); the active ticket key is prefixed and the requirement added as a "Spec:" trailer when missing. ${GUARDED} ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Conventional commit message: "type(scope): summary", then an optional body.' },
        repoPath: REPO_PATH,
      },
      required: ['message'],
    },
  },
  {
    name: 'specship_yolo_git_smart_commit',
    description: `Stage, commit and summarise in one call, in one repository or several: repoPath for one, repoPaths for a list, or allRepos:true for every repository of the project with changes. Each repository is committed on its own with the same message; a refused one keeps its index as it was. Returns the hash, branch, message, files, diffstat and what is left uncommitted, per repository. ${GUARDED} ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Conventional commit message: "type(scope): summary", then an optional body.' },
        files: STRINGS('What to stage in each repository: ["."] (default) or paths and folders.'),
        repoPath: REPO_PATH,
        repoPaths: STRINGS('Several repositories of the project to commit, e.g. ["app-service", "gateway-service"].'),
        allRepos: { type: 'boolean', description: 'Commit every repository of the project that has changes.' },
      },
      required: ['message'],
    },
  },
];

// REQ-SHELL-004..007: branches, fetch and pull, stash and unstage.
gitWriteToolDefinitions.push(
  {
    name: 'specship_yolo_git_branch',
    description: `List, create or switch branches in one repository of the project. action "list" (default): local branches with the current one, upstream and ahead/behind. "create": a new branch from "from" (default the current commit), switched to; protected and invalid names are refused. "switch": an existing branch, or a local branch tracking origin/<name>. Never forces, discards changes or deletes branches. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'switch'], description: 'list (default), create or switch.' },
        name: { type: 'string', description: 'Branch name for create or switch, e.g. feature/PROJ-12-login.' },
        from: { type: 'string', description: 'For create: the commit or branch to start from (default the current commit).' },
        repoPath: REPO_PATH,
      },
    },
  },
  {
    name: 'specship_yolo_git_sync',
    description: `Fetch from the remote, or pull the current branch by fast-forward only, in one repository or several (repoPaths, or allRepos:true for every repository of the project). A diverged branch is left unchanged for the developer to merge or rebase. Git never prompts for credentials. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['fetch', 'pull'], description: 'fetch or pull (fast-forward only).' },
        remote: { type: 'string', description: 'For fetch: one remote (default every remote).' },
        repoPath: REPO_PATH,
        repoPaths: STRINGS('Several repositories of the project, e.g. ["app-service", "gateway-service"].'),
        allRepos: { type: 'boolean', description: 'Every repository of the project.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'specship_yolo_git_stash',
    description: `Save uncommitted changes aside and bring them back, in one repository of the project: action "push" (with message, includeUntracked), "list", "show" (index, stat or patch), "pop" or "apply" (index, default 0). Stashes are never dropped or cleared. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['push', 'list', 'show', 'pop', 'apply'], description: 'push, list, show, pop or apply.' },
        message: { type: 'string', description: 'For push: a description of the stash.' },
        includeUntracked: { type: 'boolean', description: 'For push: also stash untracked files.' },
        index: { type: 'number', description: 'For show, pop and apply: which stash (0 is the newest).' },
        patch: { type: 'boolean', description: 'For show: the full diff instead of a stat.' },
        repoPath: REPO_PATH,
      },
      required: ['action'],
    },
  },
  {
    name: 'specship_yolo_git_unstage',
    description: `Unstage files in one repository of the project (the opposite of specship_yolo_git_add), leaving their changes in the working tree: files ["."] (default, everything staged) or paths and folders. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        files: STRINGS('Paths or folders relative to the repository root, or ["."] for everything staged (default).'),
        repoPath: REPO_PATH,
      },
    },
  },
);

export const GIT_WRITE_TOOL_NAMES: readonly string[] = gitWriteToolDefinitions.map((t) => t.name);

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const fail = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }], isError: true });

const seconds = (ms: number): string => `${Number((ms / 1000).toFixed(1))} s`;

/** One-line failure for a git call that did not succeed (REQ-GIT-011). */
export function gitFailure(what: string, r: GitRunResult): ToolResult {
  if (r.timedOut) return fail(`git ${what} was stopped after ${seconds(r.timeoutMs)}, its time limit.`);
  const msg = r.stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 4).join(' ') || `exit code ${r.code}`;
  return fail(`git ${what} failed: ${msg}`);
}

const withTruncation = (out: string, r: GitRunResult): string =>
  r.truncated ? `${out}\n[output truncated at 1 MB]` : out;

/** The repository to act on (REQ-GIT-002), or an error result. */
async function repoRoot(projectRoot: string, repoPath: unknown): Promise<string | ToolResult> {
  const scope = await scopeRepo(projectRoot, repoPath);
  return scope.ok ? scope.path : fail(scope.reason);
}

/** Handle one read tool. `projectRoot` is the project the server serves. */
export async function handleGitRead(toolName: string, args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  if (toolName === 'specship_yolo_git_repos') return handleGitRepos(projectRoot);
  let gitArgs: string[];
  try {
    switch (toolName) {
      case 'specship_yolo_git_status': gitArgs = STATUS_ARGS; break;
      case 'specship_yolo_git_diff': gitArgs = buildDiffArgs(args); break;
      case 'specship_yolo_git_log': gitArgs = buildLogArgs(args); break;
      case 'specship_yolo_git_show': gitArgs = buildShowArgs(args); break;
      case 'specship_yolo_git_blame': gitArgs = buildBlameArgs(args); break;
      case 'specship_yolo_git_raw': {
        const d = decideRawArgs(args.args);
        if (!d.allow) return fail(d.reason);
        gitArgs = d.args;
        break;
      }
      default: return fail(`Unknown git tool: ${toolName}`);
    }
  } catch (e) {
    if (e instanceof GitArgumentError) return fail(e.message.charAt(0).toUpperCase() + e.message.slice(1));
    throw e;
  }

  const root = await repoRoot(projectRoot, args.repoPath);
  if (typeof root !== 'string') return root;
  const r = await runGit(root, gitArgs);
  const what = gitArgs[0]!;
  if (r.code !== 0) return gitFailure(what, r);

  switch (toolName) {
    case 'specship_yolo_git_status': {
      // Branch rules come from the served project's config (REQ-GIT-009).
      const report = parseStatus(r.stdout);
      const rules = loadGitRules(projectRoot);
      const protectedBranch = report.branch !== null && isProtectedBranch(report.branch, rules.protectedBranches);
      return text(JSON.stringify({ ...report, protectedBranch, configWarning: rules.warning }, null, 2));
    }
    case 'specship_yolo_git_log':
      if (logIsText(args)) return text(withTruncation(r.stdout.trimEnd() || 'No commits found.', r));
      return text(JSON.stringify({ commits: parseLog(r.stdout), truncated: r.truncated || undefined }, null, 2));
    default:
      return text(withTruncation(r.stdout.trimEnd() || (what === 'diff' ? 'No differences.' : 'No output.'), r));
  }
}

// ---------------------------------------------------------------- REQ-GIT-012

/** The project's repositories with their state (REQ-GIT-012). */
export async function handleGitRepos(projectRoot: string): Promise<ToolResult> {
  const { repos, truncated } = await findRepos(projectRoot);
  if (repos.length === 0) return fail(`No git repositories in ${projectRoot} or up to ${REPO_SEARCH_DEPTH} folders below it.`);
  const rows = [];
  for (const repo of repos) {
    const r = await runGit(repo.absPath, STATUS_ARGS);
    if (r.code !== 0) { rows.push({ ...repo, error: gitFailure('status', r).content[0]!.text }); continue; }
    const st = parseStatus(r.stdout);
    rows.push({
      ...repo,
      branch: st.branch,
      upstream: st.upstream,
      ahead: st.ahead,
      behind: st.behind,
      staged: st.staged.length,
      changed: st.modified.length + st.deleted.length + st.conflicted.length,
      untracked: st.untracked.length,
      clean: st.clean,
    });
  }
  return text(JSON.stringify({
    project: projectRoot,
    repositories: rows,
    ...(truncated ? { note: `Stopped after ${MAX_REPOS} repositories.` } : {}),
  }, null, 2));
}

// ---------------------------------------------------------------- REQ-GIT-004..007

/** Every changed path of a repository, relative to its root. */
async function changedPaths(repo: string): Promise<string[] | ToolResult> {
  const r = await runGit(repo, STATUS_ARGS);
  if (r.code !== 0) return gitFailure('status', r);
  const st = parseStatus(r.stdout);
  return [...new Set([
    ...st.staged.map((x) => x.path), ...st.modified, ...st.deleted, ...st.untracked, ...st.conflicted,
    ...st.renamed.flatMap((x) => [x.from, x.to]),
  ])];
}

const stringList = (v: unknown, name: string, fallback?: string[]): string[] | ToolResult => {
  if (v === undefined || v === null) return fallback ?? fail(`${name} is required.`);
  if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === 'string' && x.trim() !== '')) {
    return fail(`${name} must be a non-empty list of paths.`);
  }
  return v as string[];
};

type StageOutcome = { ok: true; staged: string[]; skipped: string[]; unchanged: string[] } | { ok: false; reason: string };

/** Stage `files` in `repo` under REQ-GIT-004. */
async function stageIn(repo: string, files: string[]): Promise<StageOutcome> {
  const all = await changedPaths(repo);
  if (!Array.isArray(all)) return { ok: false, reason: all.content[0]!.text };
  // git reports a repository nested inside this one as one untracked folder
  // ("inner/"); staging it would record an embedded repository, so it is
  // skipped and left to its own commit.
  const nested = all.filter((p) => p.endsWith('/'));
  const changed = all.filter((p) => !p.endsWith('/'));
  const plan = planStaging(files, changed, repo);
  if (plan.refused.length > 0) {
    return {
      ok: false,
      reason: `Refused: ${plan.refused.join(', ')} ${plan.refused.length === 1 ? 'is' : 'are'} outside the repository, a guard file or SpecShip state, which the git tools never stage. Nothing was staged.`,
    };
  }
  // Literal pathspecs, in batches that keep the command line short on Windows.
  for (let i = 0; i < plan.stage.length; i += 100) {
    const batch = plan.stage.slice(i, i + 100).map((p) => `:(literal)${p}`);
    const r = await runGit(repo, ['add', '--', ...batch]);
    if (r.code !== 0) return { ok: false, reason: gitFailure('add', r).content[0]!.text };
  }
  const nestedHit = nested.map((p) => p.replace(/\/$/, '')).filter((p) => files.some((f) => {
    const rel = f.trim().replace(/\\/g, '/').replace(/\/$/, '');
    return rel === '.' || rel === p || p.startsWith(`${rel}/`);
  }));
  return { ok: true, staged: plan.stage, skipped: [...plan.skipped, ...nestedHit.map((p) => `${p}/ (a separate repository)`)], unchanged: plan.unchanged };
}

export async function handleGitAdd(args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const files = stringList(args.files, 'files', ['.']);
  if (!Array.isArray(files)) return files;
  const scope = await scopeRepo(projectRoot, args.repoPath);
  if (!scope.ok) return fail(scope.reason);
  const out = await stageIn(scope.path, files);
  if (!out.ok) return fail(out.reason);
  return text(JSON.stringify({
    repo: scope.path, staged: out.staged, skipped: out.skipped, unchanged: out.unchanged,
    ...(out.staged.length === 0 ? { note: 'Nothing to stage.' } : {}),
  }, null, 2));
}

type CommitOutcome =
  | { ok: true; hash: string; branch: string | null; message: string; files: { path: string; status: string }[]; stat: string }
  | { ok: false; reason: string };

const NAME_STATUS: Record<string, string> = { M: 'modified', A: 'new file', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed' };

/** Commit what is staged in `repo` under REQ-GIT-005 and REQ-GIT-006. */
async function commitStaged(repo: string, message: unknown, projectRoot: string): Promise<CommitOutcome> {
  const stagedR = await runGit(repo, ['diff', '--cached', '--name-only', '-z']);
  if (stagedR.code !== 0) return { ok: false, reason: gitFailure('diff', stagedR).content[0]!.text };
  const staged = stagedR.stdout.split('\0').filter(Boolean);
  const head = await runGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const branch = head.code === 0 ? head.stdout.trim() || null : null;

  // The served project's work state and rules apply to every repository in it.
  const workRoot = resolveWorkRoot(projectRoot);
  const state = readWorkState(workRoot);
  const rules = loadGitRules(projectRoot);
  const d = decideCommit(state, staged, branch, rules.protectedBranches, guardAllowGlobs(workRoot));
  if (!d.allow) return { ok: false, reason: d.reason };
  const m = completeCommitMessage(message, { ticket: state.ticket?.key, requirement: state.requirement });
  if (!m.ok) return { ok: false, reason: m.reason };

  const bypass = d.consumeBypass ? activeBypass(state) : undefined;
  // Never --no-verify: the repository's pre-commit hook still runs.
  const c = await runGit(repo, ['commit', '-m', m.message], { timeoutMs: 120_000 });
  if (c.code !== 0) {
    if (c.timedOut) return { ok: false, reason: gitFailure('commit', c).content[0]!.text };
    const out = `${c.stdout}\n${c.stderr}`.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).slice(0, 30).join('\n');
    return { ok: false, reason: `git commit failed (the pre-commit hook or git refused it):\n${out || `exit code ${c.code}`}` };
  }
  if (bypass) {
    // The pre-commit hook consumes the bypass when installed; otherwise do it here, once.
    const after = readWorkState(workRoot);
    const same = after.bypasses.find((b) => b.at === bypass.at && b.reason === bypass.reason);
    if (same && !same.consumedAt) {
      same.consumedAt = new Date().toISOString();
      writeWorkState(workRoot, after);
      appendGuardEvent(workRoot, { type: 'bypass_used', state: after.state });
    }
  }
  const hash = (await runGit(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  const ns = await runGit(repo, ['show', '--name-status', '--format=', '--no-ext-diff', '--no-textconv', 'HEAD']);
  const files = ns.stdout.split('\n').filter(Boolean).map((l) => {
    const [st = '', ...rest] = l.split('\t');
    return { path: rest[rest.length - 1] ?? '', status: NAME_STATUS[st[0] ?? ''] ?? st };
  });
  const stat = (await runGit(repo, ['show', '--stat', '--format=', '--no-ext-diff', '--no-textconv', 'HEAD'])).stdout.trimEnd();
  return { ok: true, hash, branch, message: m.message, files, stat };
}

export async function handleGitCommit(args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const scope = await scopeRepo(projectRoot, args.repoPath);
  if (!scope.ok) return fail(scope.reason);
  const c = await commitStaged(scope.path, args.message, projectRoot);
  if (!c.ok) return fail(c.reason);
  const { ok: _ok, ...rest } = c;
  return text(JSON.stringify({ repo: scope.path, ...rest }, null, 2));
}

type SmartEntry = { repo: string; ok: boolean; [k: string]: unknown };

/** Stage, commit and summarise one repository; a refusal restores its index (REQ-GIT-007.A2). */
async function smartCommitOne(repo: string, files: string[], message: unknown, projectRoot: string): Promise<SmartEntry> {
  const before = await runGit(repo, ['write-tree']);
  if (before.code !== 0) return { repo, ok: false, error: `The index of ${repo} cannot be saved (unresolved conflicts?): ${gitFailure('write-tree', before).content[0]!.text}` };
  const restore = async (): Promise<void> => { await runGit(repo, ['read-tree', before.stdout.trim()]); };
  const staged = await stageIn(repo, files);
  if (!staged.ok) { await restore(); return { repo, ok: false, error: staged.reason }; }
  const c = await commitStaged(repo, message, projectRoot);
  if (!c.ok) { await restore(); return { repo, ok: false, error: c.reason, ...(staged.skipped.length ? { skipped: staged.skipped } : {}) }; }
  const st = await runGit(repo, STATUS_ARGS);
  const after = st.code === 0 ? parseStatus(st.stdout) : null;
  const { ok: _ok, ...rest } = c;
  return {
    repo,
    ok: true,
    ...rest,
    skipped: staged.skipped,
    clean: after?.clean ?? false,
    ...(after && !after.clean ? { leftModified: [...after.modified, ...after.deleted], leftUntracked: after.untracked } : {}),
  };
}

export async function handleGitSmartCommit(args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const files = stringList(args.files, 'files', ['.']);
  if (!Array.isArray(files)) return files;
  const many = args.allRepos === true || args.repoPaths !== undefined;
  if (args.allRepos === true && args.repoPaths !== undefined) return fail('Pass repoPaths or allRepos, not both.');

  let targets: string[] = [];
  if (args.allRepos === true) {
    const { repos } = await findRepos(projectRoot);
    for (const r of repos) {
      const changed = await changedPaths(r.absPath);
      if (Array.isArray(changed) && changed.length > 0) targets.push(r.absPath);
    }
    if (targets.length === 0) return text('No repository of the project has changes to commit.');
  } else {
    const list = args.repoPaths !== undefined ? stringList(args.repoPaths, 'repoPaths') : [args.repoPath as string];
    if (!Array.isArray(list)) return list;
    for (const p of list) {
      const scope = await scopeRepo(projectRoot, p);
      if (!scope.ok) return fail(`${scope.reason} Nothing was committed.`);
      if (!targets.includes(scope.path)) targets.push(scope.path);
    }
  }

  const entries: SmartEntry[] = [];
  for (const repo of targets) entries.push(await smartCommitOne(repo, files, args.message, projectRoot));
  const anyFailed = entries.some((e) => !e.ok);
  if (!many) {
    const e = entries[0]!;
    if (!e.ok) return fail(String(e.error));
    return text(JSON.stringify(e, null, 2));
  }
  const body = text(JSON.stringify({ committed: entries.filter((e) => e.ok).length, failed: entries.filter((e) => !e.ok).length, repositories: entries }, null, 2));
  return anyFailed ? { ...body, isError: true } : body;
}

/** Handle one write tool. */
export async function handleGitWrite(toolName: string, args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  switch (toolName) {
    case 'specship_yolo_git_add': return handleGitAdd(args, projectRoot);
    case 'specship_yolo_git_commit': return handleGitCommit(args, projectRoot);
    case 'specship_yolo_git_smart_commit': return handleGitSmartCommit(args, projectRoot);
    case 'specship_yolo_git_branch': return handleGitBranch(args, projectRoot);
    case 'specship_yolo_git_sync': return handleGitSync(args, projectRoot);
    case 'specship_yolo_git_stash': return handleGitStash(args, projectRoot);
    case 'specship_yolo_git_unstage': return handleGitUnstage(args, projectRoot);
    default: return fail(`Unknown git tool: ${toolName}`);
  }
}

// ---------------------------------------------------------------- REQ-SHELL-004..007

const gitText = (r: GitRunResult): string => `${r.stdout}\n${r.stderr}`.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).slice(0, 40).join('\n');
const currentBranch = async (repo: string): Promise<string | null> => {
  const r = await runGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() || null : null;
};
const REF_ARG = /^[A-Za-z0-9._/@{}~^-]+$/;

/** Branches: list, create, switch (REQ-SHELL-004). */
export async function handleGitBranch(args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const scope = await scopeRepo(projectRoot, args.repoPath);
  if (!scope.ok) return fail(scope.reason);
  const repo = scope.path;
  const action = args.action ?? 'list';
  if (action === 'list') {
    const r = await runGit(repo, ['for-each-ref', '--format=%(HEAD)%09%(refname:short)%09%(upstream:short)%09%(upstream:track)%09%(objectname:short)', 'refs/heads']);
    if (r.code !== 0) return gitFailure('for-each-ref', r);
    const branches = r.stdout.split('\n').filter(Boolean).map((line) => {
      const [head = '', name = '', upstream = '', track = '', commit = ''] = line.split('\t');
      return {
        name, current: head.trim() === '*', commit, upstream: upstream || null,
        ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0), behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
        ...(track.includes('gone') ? { upstreamGone: true } : {}),
      };
    });
    return text(JSON.stringify({ repo, current: await currentBranch(repo), branches }, null, 2));
  }
  if (action === 'create') {
    const rules = loadGitRules(projectRoot);
    const bad = decideBranchName(args.name, rules.protectedBranches);
    if (bad) return fail(bad);
    const name = (args.name as string).trim();
    if ((await runGit(repo, ['check-ref-format', '--branch', name])).code !== 0) return fail(`Refused: git does not accept "${name}" as a branch name.`);
    if ((await runGit(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).code === 0) {
      return fail(`Refused: the branch ${name} already exists; use action "switch".`);
    }
    const from = args.from;
    if (from !== undefined && (typeof from !== 'string' || from.startsWith('-') || !REF_ARG.test(from))) return fail('Refused: from must be a branch, tag or commit.');
    if (from !== undefined && (await runGit(repo, ['rev-parse', '--verify', '--quiet', `${from as string}^{commit}`])).code !== 0) {
      return fail(`Refused: "${from as string}" is not a commit, branch or tag in ${repo}.`);
    }
    const r = await runGit(repo, ['switch', '-c', name, ...(from !== undefined ? [from as string] : [])]);
    if (r.code !== 0) return fail(`git switch -c ${name} failed:\n${gitText(r)}`);
    return text(JSON.stringify({ repo, created: name, from: from ?? 'the current commit', branch: await currentBranch(repo) }, null, 2));
  }
  if (action === 'switch') {
    const name = args.name;
    if (typeof name !== 'string' || name.trim() === '' || name.startsWith('-') || !REF_ARG.test(name)) return fail('Refused: name must be a branch name.');
    const r = await runGit(repo, ['switch', name.trim()]);
    if (r.code !== 0) {
      const out = gitText(r);
      const advice = /would be overwritten|commit your changes or stash them/i.test(out)
        ? '\nCommit the changes (specship_yolo_git_smart_commit) or stash them (specship_yolo_git_stash action "push") first.'
        : '';
      return fail(`git switch ${name} failed:\n${out}${advice}`);
    }
    return text(JSON.stringify({ repo, branch: await currentBranch(repo), message: gitText(r) }, null, 2));
  }
  return fail('Refused: action must be list, create or switch.');
}

/** The repositories a multi-repo call acts on: repoPaths, allRepos, or repoPath. */
async function targetRepos(args: Record<string, unknown>, projectRoot: string): Promise<{ ok: true; repos: string[]; many: boolean } | { ok: false; reason: string }> {
  if (args.allRepos === true && args.repoPaths !== undefined) return { ok: false, reason: 'Pass repoPaths or allRepos, not both.' };
  if (args.allRepos === true) {
    const { repos } = await findRepos(projectRoot);
    if (repos.length === 0) return { ok: false, reason: `No git repositories in ${projectRoot}.` };
    return { ok: true, repos: repos.map((r) => r.absPath), many: true };
  }
  const list = args.repoPaths !== undefined ? args.repoPaths : [args.repoPath];
  if (args.repoPaths !== undefined && (!Array.isArray(list) || list.length === 0)) return { ok: false, reason: 'repoPaths must be a non-empty list.' };
  const repos: string[] = [];
  for (const p of list as unknown[]) {
    const scope = await scopeRepo(projectRoot, p);
    if (!scope.ok) return { ok: false, reason: scope.reason };
    if (!repos.includes(scope.path)) repos.push(scope.path);
  }
  return { ok: true, repos, many: args.repoPaths !== undefined };
}

const AUTH_HINT = /authentication failed|could not read (username|password)|terminal prompts disabled|permission denied \(publickey\)|403|401/i;

async function syncOne(repo: string, action: 'fetch' | 'pull', remote: string | undefined): Promise<{ repo: string; ok: boolean; [k: string]: unknown }> {
  const t = { timeoutMs: GIT_PUSH_TIMEOUT_MS };
  const failed = (r: GitRunResult, what: string) => {
    const out = r.timedOut ? `git ${what} stopped after ${GIT_PUSH_TIMEOUT_MS / 1000} s.` : gitText(r);
    const hint = AUTH_HINT.test(out) ? ' The remote needs credentials git could not get without a prompt: the developer runs git fetch once in their own terminal to sign in.' : '';
    return { repo, ok: false, error: `git ${what} failed:\n${out}${hint}` };
  };
  if (action === 'fetch') {
    const r = await runGit(repo, ['fetch', remote ?? '--all'], t);
    return r.code === 0 ? { repo, ok: true, fetched: remote ?? 'all remotes', output: gitText(r) || 'Up to date.' } : failed(r, 'fetch');
  }
  const branch = await currentBranch(repo);
  if (!branch) return { repo, ok: false, error: 'HEAD is detached; switch to a branch before pulling.' };
  const up = await runGit(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (up.code !== 0) return { repo, ok: false, error: `${branch} has no upstream branch, so there is nothing to pull.` };
  const before = (await runGit(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  const r = await runGit(repo, ['pull', '--ff-only', '--no-rebase'], t);
  if (r.code !== 0) {
    const out = gitText(r);
    if (/not possible to fast-forward|diverg/i.test(out)) {
      return { repo, ok: false, diverged: true, error: `${branch} has diverged from ${up.stdout.trim()}: nothing was changed. Merging or rebasing is left to the developer.` };
    }
    return failed(r, 'pull');
  }
  const after = (await runGit(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  return { repo, ok: true, branch, upstream: up.stdout.trim(), updated: before !== after, from: before.slice(0, 12), to: after.slice(0, 12) };
}

/** Fetch, or pull by fast-forward (REQ-SHELL-005). */
export async function handleGitSync(args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const action = args.action;
  if (action !== 'fetch' && action !== 'pull') return fail('Refused: action must be fetch or pull.');
  const remote = args.remote;
  if (remote !== undefined && (typeof remote !== 'string' || !/^[A-Za-z0-9._-]+$/.test(remote) || remote.startsWith('-'))) return fail('Refused: remote must be a remote name, e.g. origin.');
  const t = await targetRepos(args, projectRoot);
  if (!t.ok) return fail(t.reason);
  const entries = [];
  for (const repo of t.repos) entries.push(await syncOne(repo, action, remote as string | undefined));
  if (!t.many) {
    const e = entries[0]!;
    return e.ok ? text(JSON.stringify(e, null, 2)) : fail(String(e.error));
  }
  const body = text(JSON.stringify({ ok: entries.filter((e) => e.ok).length, failed: entries.filter((e) => !e.ok).length, repositories: entries }, null, 2));
  return entries.some((e) => !e.ok) ? { ...body, isError: true } : body;
}

/** Stash push, list, show, pop and apply; never drop (REQ-SHELL-006). */
export async function handleGitStash(args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const scope = await scopeRepo(projectRoot, args.repoPath);
  if (!scope.ok) return fail(scope.reason);
  const repo = scope.path;
  const idx = args.index ?? 0;
  if (!Number.isInteger(idx) || (idx as number) < 0 || (idx as number) > 1000) return fail('Refused: index must be a whole number from 0.');
  const ref = `stash@{${idx as number}}`;
  switch (args.action) {
    case 'push': {
      const msg = args.message;
      if (msg !== undefined && (typeof msg !== 'string' || /[\0\r\n]/.test(msg) || msg.length > 500)) return fail('Refused: message must be one line of at most 500 characters.');
      const r = await runGit(repo, ['stash', 'push', ...(args.includeUntracked === true ? ['--include-untracked'] : []), ...(msg ? ['-m', msg as string] : [])]);
      if (r.code !== 0) return fail(`git stash push failed:\n${gitText(r)}`);
      return text(JSON.stringify({ repo, saved: !/no local changes to save/i.test(r.stdout + r.stderr), message: gitText(r) }, null, 2));
    }
    case 'list': {
      const r = await runGit(repo, ['stash', 'list', '--format=%gd%x09%cr%x09%gs']);
      if (r.code !== 0) return gitFailure('stash list', r);
      const stashes = r.stdout.split('\n').filter(Boolean).map((l) => { const [stash = '', when = '', subject = ''] = l.split('\t'); return { stash, when, subject }; });
      return text(JSON.stringify({ repo, stashes }, null, 2));
    }
    case 'show': {
      const r = await runGit(repo, ['stash', 'show', '--no-ext-diff', '--no-textconv', args.patch === true ? '-p' : '--stat', ref]);
      if (r.code !== 0) return fail(`git stash show ${ref} failed:\n${gitText(r)}`);
      return text(r.stdout.trimEnd() || '(empty)');
    }
    case 'pop':
    case 'apply': {
      const r = await runGit(repo, ['stash', args.action, ref]);
      if (r.code !== 0) return fail(`git stash ${args.action} ${ref} did not finish cleanly:\n${gitText(r)}`);
      return text(JSON.stringify({ repo, [args.action === 'pop' ? 'popped' : 'applied']: ref, message: gitText(r) }, null, 2));
    }
    default:
      return fail('Refused: action must be push, list, show, pop or apply. Dropping stashes is left to the developer.');
  }
}

/** Unstage files, keeping their changes (REQ-SHELL-007). */
export async function handleGitUnstage(args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const files = stringList(args.files, 'files', ['.']);
  if (!Array.isArray(files)) return files;
  const scope = await scopeRepo(projectRoot, args.repoPath);
  if (!scope.ok) return fail(scope.reason);
  const repo = scope.path;
  const rel: string[] = [];
  for (const f of files) {
    const r = repoRelative(f, repo);
    if (r === null) return fail(`Refused: ${f} is outside the repository ${repo}. Nothing was unstaged.`);
    rel.push(r);
  }
  const specs = rel.map((p) => (p === '.' ? '.' : `:(literal)${p}`));
  const hasHead = (await runGit(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
  const r = hasHead
    ? await runGit(repo, ['restore', '--staged', '--', ...specs])
    : await runGit(repo, ['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', ...specs]);
  if (r.code !== 0) return fail(`git ${hasHead ? 'restore --staged' : 'rm --cached'} failed:\n${gitText(r)}`);
  const st = await runGit(repo, ['diff', '--cached', '--name-only', '-z']);
  return text(JSON.stringify({ repo, unstaged: rel, stillStaged: st.stdout.split('\0').filter(Boolean) }, null, 2));
}
