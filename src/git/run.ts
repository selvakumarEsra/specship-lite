/**
 * Run the `git` executable for the yolo git tools (GIT-DOC, REQ-GIT-011).
 *
 * No shell: arguments go to git as an argv list, so nothing in them is ever
 * interpreted by a shell. No prompts: a remote asking for credentials fails
 * instead of waiting. No optional locks: `git status` does not rewrite the
 * index, so the read tools leave `.git/` as they found it (REQ-GIT-001.A4).
 */

import { spawn } from 'child_process';

export interface GitRunOptions {
  /** Stop git after this long (default 30 s). */
  timeoutMs?: number;
  /** Keep at most this many bytes of stdout (default 1 MB). */
  maxBytes?: number;
}

export interface GitRunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** stdout was cut at `maxBytes`. */
  truncated: boolean;
  /** git was stopped at `timeoutMs`. */
  timedOut: boolean;
}

export const GIT_TIMEOUT_MS = 30_000;
export const GIT_MAX_BYTES = 1024 * 1024;

/** Environment for every git call: no prompts, no optional locks, stable output. */
export function gitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
    LC_ALL: 'C',
  };
}

export function runGit(cwd: string, args: readonly string[], opts: GitRunOptions = {}): Promise<GitRunResult> {
  const timeoutMs = opts.timeoutMs ?? GIT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? GIT_MAX_BYTES;
  return new Promise((resolve) => {
    const child = spawn('git', ['--no-pager', ...args], {
      cwd,
      env: gitEnv(),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    let outBytes = 0;
    let truncated = false;
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (truncated) return;
      const room = maxBytes - outBytes;
      if (chunk.length > room) {
        out.push(chunk.subarray(0, room));
        outBytes = maxBytes;
        truncated = true;
        child.kill('SIGKILL');
        return;
      }
      out.push(chunk);
      outBytes += chunk.length;
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
    });

    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: truncated ? 0 : code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: stderr.trim(),
        truncated,
        timedOut,
      });
    };
    child.on('error', (err) => {
      stderr = `could not run git: ${err.message}`;
      finish(127);
    });
    child.on('close', (code) => finish(code ?? (timedOut ? 124 : 1)));
  });
}
