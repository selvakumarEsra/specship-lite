/**
 * Raise a pull request for a completed, verified JIRA implementation run
 * (REQ-JIRA-006), through a git-host connector.
 *
 * SpecShip-lite (REQ-LITE-005) removed the GitHub CLI path: every enterprise
 * repo is on Bitbucket Data Center, and the Bitbucket connector arrives in
 * Phase 6. Until a connector is supplied, `raisePullRequest` reports
 * `no-git-host-connector` and does nothing — it never pushes and never claims a
 * PR exists. Every connector step goes through an injectable shell seam so the
 * suite never runs a real `git push`.
 *
 * Guarantees:
 *   - A3: on any failure we return the reason and DO NOTHING destructive — the
 *     branch and worktree stay intact for a manual PR.
 *   - A1/A2: the PR title and body embed the issue key so Jira's development
 *     panel links the PR back to the ticket.
 *   - REQ-JIRA-009: no credential/secret is handled or echoed here.
 */

import { spawnSync } from 'child_process';

/** Result of a single shell invocation through the seam. */
export interface ShellResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Injectable shell runner — stubbed in tests, real `spawnSync` in prod. */
export type ShellRunner = (
  command: string,
  args: string[],
  cwd?: string,
) => ShellResult;

/** Discriminated outcome of a PR-raise attempt. */
export type PullRequestOutcome =
  | { ok: true; url: string }
  | {
      ok: false;
      reason: 'no-git-host-connector' | 'push-failed' | 'create-failed';
      message: string;
    };

export interface RaisePullRequestOptions {
  /** Project root (the git repo the worktree branches from). */
  repoRoot: string;
  /** The worktree branch carrying the implementation (and the issue key). */
  branchName: string;
  /** Filesystem path of the worktree the push/PR is created from. */
  worktreePath: string;
  /** The source JIRA issue key (for the caller's title/body; embedded already). */
  issueKey: string;
  /** PR title (build with `buildPrTitle`). */
  title: string;
  /** PR body (build with `buildPrBody`). */
  body: string;
  /** Shell seam override (default: `spawnSync`). Tests always pass a stub. */
  shell?: ShellRunner;
  /**
   * The git-host connector that opens the PR once the branch is pushed
   * (Bitbucket Data Center in Phase 6). Absent → `no-git-host-connector`.
   */
  gitHost?: GitHostConnector;
}

/** A git host that can open a pull request for an already-pushed branch. */
export interface GitHostConnector {
  /** Display name for messages, e.g. `Bitbucket Data Center`. */
  name: string;
  createPullRequest(input: { branchName: string; title: string; body: string }): Promise<
    { ok: true; url: string } | { ok: false; message: string }
  >;
}

/** The default shell runner — wraps `spawnSync`. Never used under test. */
function defaultShell(command: string, args: string[], cwd?: string): ShellResult {
  const r = spawnSync(command, args, {
    cwd,
    encoding: 'utf-8',
    windowsHide: true,
  });
  return {
    // ENOENT (command not found) surfaces as a null status — treat as failure.
    status: r.status,
    stdout: (r.stdout ?? '').toString(),
    stderr: (r.stderr ?? '').toString(),
  };
}

/**
 * The PR title (A1): `<ISSUE-KEY>: <spec title>`. The leading key makes the PR
 * traceable to the ticket at a glance and is one of the three places JIRA's dev
 * panel matches (branch name + PR title + PR body).
 */
export function buildPrTitle(issueKey: string, specTitle: string): string {
  const title = specTitle.trim() || issueKey;
  return `${issueKey}: ${title}`;
}

/**
 * The PR body (A2): the key sits on its OWN line (`Closes <KEY>` + `JIRA: <KEY>`)
 * so JIRA's development panel links the PR back to the issue. No token/secret is
 * ever embedded — only the public key (REQ-JIRA-009).
 */
export function buildPrBody(issueKey: string, specTitle: string): string {
  const title = specTitle.trim();
  const lines = [
    `Implements ${issueKey}${title ? `: ${title}` : ''}.`,
    '',
    'Raised automatically by SpecShip after the implementation completed and',
    'its verification step passed.',
    '',
    // The key on its own line is what JIRA's dev panel matches on.
    `Closes ${issueKey}`,
    `JIRA: ${issueKey}`,
  ];
  return lines.join('\n');
}

/**
 * Raise a PR for a verified run: push the branch, then ask the git-host
 * connector to open the PR — returning early with a reason on the first
 * failure and NEVER touching the branch or worktree (A3). With no connector
 * configured nothing is pushed (REQ-LITE-005.A2).
 */
export async function raisePullRequest(
  opts: RaisePullRequestOptions,
): Promise<PullRequestOutcome> {
  const shell = opts.shell ?? defaultShell;
  const { branchName, worktreePath, title, body, gitHost } = opts;

  if (!gitHost) {
    return {
      ok: false,
      reason: 'no-git-host-connector',
      message:
        'No git-host connector is configured, so no pull request was raised and nothing was pushed. ' +
        `The branch "${branchName}" and its worktree are left intact for a manual PR.`,
    };
  }

  const push = shell('git', ['push', '-u', 'origin', branchName], worktreePath);
  if (push.status !== 0) {
    return {
      ok: false,
      reason: 'push-failed',
      message:
        `Pushing branch "${branchName}" failed, so no pull request was raised: ` +
        `${push.stderr.trim() || 'unknown error'}. The branch and its worktree ` +
        'are left intact for a manual push/PR.',
    };
  }

  const created = await gitHost.createPullRequest({ branchName, title, body });
  if (!created.ok) {
    return {
      ok: false,
      reason: 'create-failed',
      message:
        `${gitHost.name} did not create the pull request: ${created.message}. ` +
        `The branch "${branchName}" was pushed and its worktree is intact — open the PR manually.`,
    };
  }
  return { ok: true, url: created.url };
}
