/**
 * Run a program for the yolo tools (GIT-DOC REQ-GIT-011, BUILD-DOC
 * REQ-BUILD-002). One runner for git, node, npm, npx and Maven.
 *
 * No shell: the program gets an argument list, so no argument is read by a
 * shell. No prompts: no terminal (on POSIX the program runs in its own
 * session), no askpass program, no interactive credential manager, `CI=true`.
 * Never hangs: at the time limit, or when output passes its limit in `head`
 * mode, the program and every process it started are killed and the call
 * returns at once, even if a grandchild still holds the output pipe.
 *
 * Output is kept from the start (`head`, for git, whose answer comes first)
 * or from the end (`tail`, for builds and tests, whose failures come last).
 */

import { spawn, spawnSync, type ChildProcess } from 'child_process';

export interface RunOptions {
  cwd: string;
  /** Stop the program after this long. */
  timeoutMs: number;
  /** Keep at most this many bytes of output. */
  maxBytes?: number;
  /** Keep the start (default) or the end of the output. */
  keep?: 'head' | 'tail';
  /** Merge stderr into the kept output, in arrival order (default: kept apart). */
  mergeStderr?: boolean;
  /** Extra environment on top of `programEnv()`. */
  env?: NodeJS.ProcessEnv;
  /** Windows only: pass the argument string to the program as written. */
  windowsVerbatimArguments?: boolean;
  /** Text written to the program's stdin, which is then closed (default: no stdin). */
  input?: string;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** Output passed `maxBytes` and was cut. */
  truncated: boolean;
  /** The program was stopped at `timeoutMs`. */
  timedOut: boolean;
  /** The time limit that applied, for the error message. */
  timeoutMs: number;
}

export const DEFAULT_MAX_BYTES = 1024 * 1024;

/**
 * Marks every program a yolo tool starts, so the SpecShip approval commands
 * refuse to run from it (REQ-BUILD-013, G8).
 */
export const AGENT_TOOL_ENV = 'SPECSHIP_AGENT_TOOL';

/** Environment for every program: no prompts, no pager, no colour, CI mode. */
export function programEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...base,
    CI: 'true',
    [AGENT_TOOL_ENV]: '1',
    GIT_TERMINAL_PROMPT: '0',
    // Set and empty: git skips core.askPass and SSH_ASKPASS too.
    GIT_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    // Git Credential Manager (the Windows default) must not open a window.
    GCM_INTERACTIVE: 'never',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    NO_UPDATE_NOTIFIER: '1',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_yes: 'false',
  };
}

const isWindows = process.platform === 'win32';

/** Kill a program and every process it started. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (isWindows) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

/**
 * The end of `text` in at most `limit` UTF-8 bytes, starting on a whole
 * character (REQ-BUILD-002.P1). The whole text when it fits.
 */
export function keepTail(text: string, limit: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= limit) return text;
  let start = buf.length - limit;
  // Skip UTF-8 continuation bytes so the result starts on a character.
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString('utf8');
}

/** The start of `text` in at most `limit` UTF-8 bytes, ending on a whole character. */
function keepHead(buf: Buffer, limit: number): string {
  if (buf.length <= limit) return buf.toString('utf8');
  let end = limit;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

export function runProgram(command: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const keep = opts.keep ?? 'head';
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(command, [...args], {
        cwd: opts.cwd,
        env: { ...programEnv(), ...opts.env },
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: opts.windowsVerbatimArguments ?? false,
        // POSIX: a new session, so there is no terminal to prompt on and the
        // whole group can be killed. Not on Windows, where it opens a console.
        detached: !isWindows,
        stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
      if (opts.input !== undefined && child.stdin) {
        child.stdin.on('error', () => undefined);
        child.stdin.end(opts.input);
      }
    } catch (err) {
      resolve({ code: 127, stdout: '', stderr: `could not start ${command}: ${(err as Error).message}`, truncated: false, timedOut: false, timeoutMs: opts.timeoutMs });
      return;
    }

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
      const all = Buffer.concat(out);
      const stdout = keep === 'tail' ? keepTail(all.toString('utf8'), maxBytes) : keepHead(all, maxBytes);
      resolve({ code, stdout, stderr: stderr.trim(), truncated, timedOut, timeoutMs: opts.timeoutMs });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      finish(124);
    }, opts.timeoutMs);

    const take = (chunk: Buffer): void => {
      if (keep === 'head') {
        if (truncated) return;
        const room = maxBytes - outBytes;
        if (chunk.length > room) {
          out.push(chunk.subarray(0, room));
          outBytes = maxBytes;
          truncated = true;
          // Nothing more is wanted; stop the program rather than wait for it.
          killTree(child);
          finish(0);
          return;
        }
        out.push(chunk);
        outBytes += chunk.length;
        return;
      }
      // tail: keep the newest chunks, dropping whole old chunks past twice the
      // limit; keepTail trims to the exact limit at the end.
      out.push(chunk);
      outBytes += chunk.length;
      if (outBytes > maxBytes) truncated = true;
      while (out.length > 1 && outBytes - out[0]!.length >= maxBytes) {
        outBytes -= out.shift()!.length;
      }
    };

    child.stdout!.on('data', take);
    child.stderr!.on('data', (chunk: Buffer) => {
      if (opts.mergeStderr) take(chunk);
      else if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      stderr = `could not start ${command}: ${err.message}`;
      finish(127);
    });
    child.on('close', (code) => finish(code ?? 1));
  });
}
