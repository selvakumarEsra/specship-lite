/**
 * Event identity (TELEM-DOC, REQ-TELEM-002.A4): repo, branch and commit from
 * git; team and developer from the telemetry config. The developer id is the
 * configured SSO subject — git's user email is never read.
 */

import * as path from 'path';
import { execFileSync } from 'child_process';
import type { TelemetryConfig } from './config';

export interface TelemetryIdentity {
  repo: string | null;
  branch: string | null;
  commit: string | null;
  team: string | null;
  developer: string | null;
}

function git(projectRoot: string, args: string[]): string | null {
  try {
    const out = execFileSync('git', args, {
      cwd: projectRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/** `payments-core` from `ssh://git@host/team/payments-core.git`. */
export function repoNameFromRemote(remote: string): string | null {
  const last = remote.replace(/\/+$/, '').split(/[/:]/).pop();
  if (!last) return null;
  return last.replace(/\.git$/, '') || null;
}

export function resolveIdentity(projectRoot: string, config: TelemetryConfig | null): TelemetryIdentity {
  const remote = git(projectRoot, ['remote', 'get-url', 'origin']);
  const repo = (remote && repoNameFromRemote(remote)) || path.basename(path.resolve(projectRoot)) || null;
  let branch = git(projectRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === 'HEAD') branch = null; // detached (typical on Jenkins)
  // Jenkins exposes the branch and commit when the checkout is detached.
  branch = branch ?? (process.env.BRANCH_NAME || process.env.GIT_BRANCH || null);
  const commit = git(projectRoot, ['rev-parse', 'HEAD']) ?? (process.env.GIT_COMMIT || null);
  return {
    repo,
    branch,
    commit,
    team: config?.team ?? null,
    developer: config?.developer ?? null,
  };
}
