/**
 * `specship ship` — stage 12 (GATE-DOC, REQ-GATE-006). Runs only after
 * approval 2: commits what the stages left (prefixed with the Jira key),
 * pushes the branch, raises the Bitbucket pull request with the report summary
 * and the Jira key, moves the Jira issue to in review, and records the pull
 * request. Any failure leaves the branch and the state intact.
 */

import { spawnSync } from 'child_process';
import { buildBitbucketPrDescription } from '../connectors/bitbucket';
import { buildPrTitle, raisePullRequest, type GitHostConnector, type ShellRunner } from '../jira/pull-request';
import { findRequirement } from '../guard/spec-lookup';
import { hasApproval, readWorkState, transitionWorkState, type WorkState } from '../guard/work-state';

export interface ShipJira {
  transitionIssue(key: string, nameOrId: string): Promise<{ transitioned?: string; skipped?: string; reason?: string }>;
}

export interface ShipOptions {
  projectRoot: string;
  worktreePath: string;
  branchName?: string;
  gitHost: (GitHostConnector & { lastPullRequest?: { id: number; url: string } }) | null;
  jira?: { client: ShipJira; inReview: string } | null;
  shell?: ShellRunner;
}

export interface ShipResult {
  ok: boolean;
  state: WorkState;
  reason?: string;
  url?: string;
  lines: string[];
}

function defaultShell(command: string, args: string[], cwd?: string) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf-8', windowsHide: true });
  return { status: r.status, stdout: (r.stdout ?? '').toString(), stderr: (r.stderr ?? '').toString() };
}

export async function runShip(opts: ShipOptions): Promise<ShipResult> {
  const shell = opts.shell ?? defaultShell;
  const state = readWorkState(opts.projectRoot);
  if (state.state !== 'awaiting-final' || !hasApproval(state, 2)) {
    return {
      ok: false,
      state,
      reason: 'no-approval',
      lines: [`Stage 12 needs approval 2 (state "${state.state}"). The developer approves with \`specship approve\` in their terminal. Nothing was pushed.`],
    };
  }
  const requirement = state.requirement ?? '';
  const info = requirement ? findRequirement(opts.worktreePath, requirement) ?? findRequirement(opts.projectRoot, requirement) : null;
  const issueKey = info?.jiraKey ?? state.ticket?.key;
  const titleText = info?.title ?? state.ticket?.summary ?? requirement;
  const branchName = opts.branchName ?? state.branch ?? shell('git', ['rev-parse', '--abbrev-ref', 'HEAD'], opts.worktreePath).stdout.trim();

  // Commit what the stages left, keyed to the issue (REQ-JIRAPUB-004 convention).
  const dirty = shell('git', ['status', '--porcelain'], opts.worktreePath);
  if (dirty.status === 0 && dirty.stdout.trim()) {
    shell('git', ['add', '-A'], opts.worktreePath);
    const msg = `${issueKey ? `${issueKey}: ` : ''}${requirement}${titleText && titleText !== requirement ? ` — ${titleText}` : ''}`;
    const c = shell('git', ['commit', '-m', msg], opts.worktreePath);
    if (c.status !== 0) {
      return { ok: false, state, reason: 'commit-failed', lines: [`Committing the stages' changes failed: ${(c.stderr || c.stdout).trim()}. Nothing was pushed.`] };
    }
  }

  // Bitbucket is optional (REQ-GATE-006.A3): without it the ticket still
  // finishes — committed on its branch, nothing pushed, no pull request.
  if (!opts.gitHost) {
    const next = transitionWorkState(opts.projectRoot, 'ship', { stage: 'shipped' });
    return {
      ok: true,
      state: next,
      reason: 'local-only',
      lines: [
        `Bitbucket is not configured, so ${requirement || 'the work'} was committed on branch ${branchName} and nothing was pushed.`,
        `To share it: git push -u origin ${branchName}, then open the pull request yourself — or run \`specship connect bitbucket\` so the next ticket raises it for you.`,
      ],
    };
  }

  const title = issueKey ? buildPrTitle(issueKey, `${requirement}${titleText && titleText !== requirement ? ` ${titleText}` : ''}`) : titleText;
  const body = buildBitbucketPrDescription({
    issueKey,
    requirement,
    title: titleText,
    reportSummary: state.reportSummary,
    scopeExpansion: state.scopeExpansion,
    bypasses: state.bypasses.map((b) => ({ reason: b.reason, at: b.at })),
  });
  const outcome = await raisePullRequest({
    repoRoot: opts.projectRoot,
    branchName,
    worktreePath: opts.worktreePath,
    issueKey: issueKey ?? requirement,
    title,
    body,
    shell,
    gitHost: opts.gitHost,
  });
  if (!outcome.ok) {
    return { ok: false, state, reason: outcome.reason, lines: [outcome.message] };
  }
  const lines = [`Pull request raised: ${outcome.url}`];
  if (issueKey && opts.jira) {
    try {
      const t = await opts.jira.client.transitionIssue(issueKey, opts.jira.inReview);
      lines.push(t.transitioned ? `Moved ${issueKey} to ${t.transitioned}.` : `${issueKey} was not moved: ${t.reason ?? 'no matching transition'}.`);
    } catch (err) {
      lines.push(`${issueKey} was not moved: ${err instanceof Error ? err.message : String(err)}.`);
    }
  }
  const pr = opts.gitHost.lastPullRequest;
  const next = transitionWorkState(opts.projectRoot, 'ship', {
    pullRequest: { url: outcome.url, ...(pr ? { id: pr.id } : {}) },
    stage: 'shipped',
  });
  return { ok: true, state: next, url: outcome.url, lines };
}
