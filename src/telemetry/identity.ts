/**
 * Event identity (TELEM-DOC REQ-TELEM-002.A4, amended by DEVPORTAL-DOC
 * REQ-DEVPORTAL-001/004).
 *
 *   - `repo` is the `origin` remote normalised to `host/path` — no scheme, no
 *     credentials, no `.git` — so every clone of a repository shares one key;
 *     the folder name when there is no remote.
 *   - `developer` is the configured id, else the git `user.email` in effect for
 *     the repository (local config before global), else null.
 *
 * Identity is cached per project for a few seconds: a hook or the MCP server
 * emits many events in a burst, and each git call is a process spawn.
 */

import * as path from 'path';
import { execFileSync } from 'child_process';
import type { TelemetryConfig } from './config';
import { detectSource } from './defaults';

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
      windowsHide: true,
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

/**
 * `git.example.com/team/app` from any remote form (REQ-DEVPORTAL-001.A1):
 * `https://user:pw@git.example.com/team/app.git`, `git@git.example.com:team/app.git`,
 * `ssh://git@git.example.com:7999/team/app.git`. Credentials, scheme, port and
 * `.git` are removed; the host is lower-cased. Null when nothing usable is left.
 */
export function normalizeRepoKey(remote: string): string | null {
  let r = remote.trim();
  if (!r) return null;
  let host = '';
  let p = '';
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(r);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(r)) {
    try {
      const u = new URL(r);
      host = u.hostname;
      p = decodeURIComponent(u.pathname);
    } catch {
      // Not a URL after all: strip scheme and credentials by hand.
      r = r.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]*@/, '');
      const i = r.indexOf('/');
      host = i < 0 ? r : r.slice(0, i);
      p = i < 0 ? '' : r.slice(i);
      host = host.replace(/:\d+$/, '');
    }
  } else if (scp) {
    host = scp[1]!;
    p = scp[2]!;
  } else {
    // A local path remote: keep its last two segments.
    const parts = r.replace(/\\/g, '/').split('/').filter(Boolean);
    return parts.slice(-2).join('/').replace(/\.git$/, '') || null;
  }
  const cleanPath = p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  const key = [host.toLowerCase(), cleanPath].filter(Boolean).join('/');
  return key || null;
}

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; git: Omit<TelemetryIdentity, 'team' | 'developer'> & { email: string | null } }>();

/** Forget cached identities (tests, or after the user changes git config). */
export function clearIdentityCache(): void {
  cache.clear();
}

function gitFacts(projectRoot: string, now: number): Omit<TelemetryIdentity, 'team' | 'developer'> & { email: string | null } {
  const key = path.resolve(projectRoot);
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.git;
  const remote = git(projectRoot, ['remote', 'get-url', 'origin']);
  const repo = (remote && normalizeRepoKey(remote)) || path.basename(key) || null;
  let branch = git(projectRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === 'HEAD') branch = null; // detached (typical on Jenkins)
  // A repository with no commit yet still names its branch.
  if (branch === null) branch = git(projectRoot, ['symbolic-ref', '--short', '-q', 'HEAD']);
  // Jenkins exposes the branch and commit when the checkout is detached.
  branch = branch ?? (process.env.BRANCH_NAME || process.env.GIT_BRANCH || null);
  const commit = git(projectRoot, ['rev-parse', 'HEAD']) ?? (process.env.GIT_COMMIT || null);
  // `git config user.email` already resolves local before global (REQ-DEVPORTAL-004.A1).
  const email = git(projectRoot, ['config', 'user.email']);
  const facts = { repo, branch, commit, email };
  cache.set(key, { at: now, git: facts });
  return facts;
}

export function resolveIdentity(projectRoot: string, config: TelemetryConfig | null, now = Date.now()): TelemetryIdentity {
  const { repo, branch, commit, email } = gitFacts(projectRoot, now);
  // A CI agent's git email names a build account, not a developer (REQ-DEVPORTAL-004.A5).
  const gitDeveloper = detectSource() === 'ci' ? null : email;
  return {
    repo,
    branch,
    commit,
    team: config?.team ?? null,
    developer: config?.developer ?? gitDeveloper ?? null,
  };
}
