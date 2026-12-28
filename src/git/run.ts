/**
 * Run the `git` executable for the yolo git tools (GIT-DOC, REQ-GIT-011).
 *
 * No shell: arguments go to git as an argv list, so nothing in them is ever
 * interpreted by a shell, and `git` is found on PATH (`git.exe` on Windows).
 * No prompts: a remote asking for credentials fails instead of waiting — no
 * terminal prompt, no askpass program, no interactive credential manager, and
 * on POSIX no controlling terminal (git runs in its own session). No optional
 * locks: `git status` does not rewrite the index, so the read tools leave
 * `.git/` as they found it (REQ-GIT-001.A4).
 *
 * Never hangs: at the time limit or the output limit git is killed with its
 * whole process group and the call returns at once, even if a helper git
 * started is still holding the output pipe.
 */

import { spawn, type ChildProcess } from 'child_process';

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
  /** The time limit that applied, for the error message. */
  timeoutMs: number;
}

export const GIT_TIMEOUT_MS = 30_000;
export const GIT_PUSH_TIMEOUT_MS = 120_000;
export const GIT_MAX_BYTES = 1024 * 1024;

/** Environment for every git call: no prompts, no optional locks, stable output. */
export function gitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    // Set and empty: git skips core.askPass and SSH_ASKPASS too.
    GIT_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    // Git Credential Manager (the Windows default) must not open a window.
    GCM_INTERACTIVE: 'never',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
    LC_ALL: 'C',
  };
}

const isWindows = process.platform === 'win32';

/** Kill git and, on POSIX, every process it started. */
function killTree(child: ChildProcess): void {
  if (!isWindows && child.pid !== undefined) {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {
      // Fall through to the direct kill.
    }
  }
  child.kill('SIGKILL');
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
      // POSIX: a new session, so git has no terminal to prompt on and the
      // whole group can be killed. Not on Windows, where it opens a console.
      detached: !isWindows,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    let outBytes = 0;
    let truncated = false;
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: stderr.trim(),
        truncated,
        timedOut,
        timeoutMs,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      finish(124);
    }, timeoutMs);

    child.stdout!.on('data', (chunk: Buffer) => {
      if (truncated) return;
      const room = maxBytes - outBytes;
      if (chunk.length > room) {
        out.push(chunk.subarray(0, room));
        outBytes = maxBytes;
        truncated = true;
        killTree(child);
        finish(0);
        return;
      }
      out.push(chunk);
      outBytes += chunk.length;
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      stderr = `could not run git: ${err.message}`;
      finish(127);
    });
    child.on('close', (code) => finish(code ?? 1));
  });
}
