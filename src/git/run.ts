/**
 * Run the `git` executable for the yolo git tools (GIT-DOC, REQ-GIT-011).
 *
 * A thin layer over the shared runner (src/exec/run.ts): no shell, no prompts,
 * the whole process group killed at the time or output limit. Git adds no
 * optional locks, so `git status` does not rewrite the index and the read
 * tools leave `.git/` as they found it (REQ-GIT-001.A4), and a stable locale.
 * Output is kept from the start, where git's answer is.
 */

import { programEnv, runProgram, type RunResult } from '../exec/run';

export interface GitRunOptions {
  /** Stop git after this long (default 30 s). */
  timeoutMs?: number;
  /** Keep at most this many bytes of stdout (default 1 MB). */
  maxBytes?: number;
}

export type GitRunResult = RunResult;

export const GIT_TIMEOUT_MS = 30_000;
export const GIT_PUSH_TIMEOUT_MS = 120_000;
export const GIT_MAX_BYTES = 1024 * 1024;

const GIT_ONLY_ENV = { GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } as const;

/** Environment for every git call: no prompts, no optional locks, stable output. */
export function gitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...programEnv(base), ...GIT_ONLY_ENV };
}

export function runGit(cwd: string, args: readonly string[], opts: GitRunOptions = {}): Promise<GitRunResult> {
  return runProgram('git', ['--no-pager', ...args], {
    cwd,
    timeoutMs: opts.timeoutMs ?? GIT_TIMEOUT_MS,
    maxBytes: opts.maxBytes ?? GIT_MAX_BYTES,
    keep: 'head',
    env: GIT_ONLY_ENV,
  });
}
