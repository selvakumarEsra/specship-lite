/**
 * Start, watch and stop local services (SVC-DOC, REQ-SVC-006..011).
 *
 * - Every started service is recorded in `.specship/services.json` (id,
 *   process id, port, command line); only a recorded process still running
 *   the recorded command line is ever stopped (REQ-SVC-006).
 * - A port held by another program is refused, naming its process id.
 * - A service starts detached with no shell, its output in
 *   `.specship/services/<id>.log`, and the tool waits until it answers on its
 *   health address or port, or fails with the end of its log (REQ-SVC-007).
 * - Services started by this process are stopped when it exits (REQ-SVC-009).
 * - The environment marks the service as started by an agent tool and bounds
 *   its memory (REQ-SVC-010).
 */

import { spawn, spawnSync, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as path from 'path';
import { AGENT_TOOL_ENV, programEnv, runProgram } from '../exec/run';
import { cmdSafeArgs } from '../buildtools/policy';
import { decideStop, type ServiceRecord } from './policy';
import type { ServicePlan } from './detect';

const isWindows = process.platform === 'win32';

// ---------------------------------------------------------------- records

export const stateFile = (root: string): string => path.join(root, '.specship', 'services.json');
export const logFile = (root: string, id: string): string => path.join(root, '.specship', 'services', `${id}.log`);

export function readRecords(root: string): ServiceRecord[] {
  try {
    const v = JSON.parse(fs.readFileSync(stateFile(root), 'utf-8'));
    return Array.isArray(v?.services) ? v.services.filter((r: ServiceRecord) => r && typeof r.id === 'string' && Number.isInteger(r.pid)) : [];
  } catch {
    return [];
  }
}

export function writeRecords(root: string, records: readonly ServiceRecord[]): void {
  const file = stateFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ services: records }, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function updateRecords(root: string, change: (records: ServiceRecord[]) => ServiceRecord[]): void {
  writeRecords(root, change(readRecords(root)));
}

// ---------------------------------------------------------------- processes

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A process's command line: null when it is not running, '' when it runs but
 * the system cannot report its command line.
 */
export async function processCommandLine(pid: number): Promise<string | null> {
  if (!isAlive(pid)) return null;
  const r = isWindows
    ? await runProgram('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { cwd: process.cwd(), timeoutMs: 10_000 })
    : await runProgram('ps', ['-o', 'command=', '-p', String(pid)], { cwd: process.cwd(), timeoutMs: 5_000 });
  if (r.code === 0) return r.stdout.trim();
  return isAlive(pid) ? '' : null;
}

/** Stop a process group (POSIX) or process tree (Windows), politely first on POSIX. */
export async function killPidTree(pid: number): Promise<void> {
  if (isWindows) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  const signal = (sig: NodeJS.Signals): void => {
    try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* gone */ } }
  };
  signal('SIGTERM');
  for (let i = 0; i < 30 && isAlive(pid); i++) await sleep(100);
  signal('SIGKILL');
  for (let i = 0; i < 20 && isAlive(pid); i++) await sleep(50);
}

function killPidTreeSync(pid: number): void {
  if (isWindows) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- ports

/** Whether something accepts TCP connections on the port, on 127.0.0.1 or ::1. */
export async function portAccepts(port: number, timeoutMs = 500): Promise<boolean> {
  const tryHost = (host: string): Promise<boolean> => new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok: boolean): void => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
  return (await tryHost('127.0.0.1')) || (await tryHost('::1'));
}

/** The process id listening on a port, when the system reports it. */
export async function findPortOwner(port: number): Promise<number | null> {
  const opts = { cwd: process.cwd(), timeoutMs: 5_000 };
  if (isWindows) {
    const r = await runProgram('netstat', ['-ano', '-p', 'TCP'], opts);
    for (const line of r.stdout.split(/\r?\n/)) {
      const m = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(line);
      if (m && Number(m[1]) === port) return Number(m[2]);
    }
    return null;
  }
  const lsof = await runProgram('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], opts);
  const pid = Number(lsof.stdout.trim().split(/\s+/)[0]);
  if (lsof.code === 0 && Number.isInteger(pid) && pid > 0) return pid;
  const ss = await runProgram('ss', ['-ltnpH', `sport = :${port}`], opts);
  const m = /pid=(\d+)/.exec(ss.stdout);
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------- environment

/**
 * The environment of a service (REQ-SVC-010): the build tools' no-prompt
 * environment, the plan's and agent's variables, then the agent-tool marker,
 * no browser, unbuffered Python, and a memory bound added to any value the
 * developer already set.
 */
export function serviceEnv(extra: Record<string, string>, memoryMb: number, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...programEnv(base), ...extra };
  env.CI = 'true';
  env[AGENT_TOOL_ENV] = '1';
  env.BROWSER = 'none';
  env.PYTHONUNBUFFERED = '1';
  const add = (key: string, value: string): void => { env[key] = [env[key], value].filter(Boolean).join(' '); };
  if (!/-Xmx/.test(env.JAVA_TOOL_OPTIONS ?? '')) add('JAVA_TOOL_OPTIONS', `-Xmx${memoryMb}m`);
  if (!/--max-old-space-size/.test(env.NODE_OPTIONS ?? '')) add('NODE_OPTIONS', `--max-old-space-size=${memoryMb}`);
  env.GOMEMLIMIT ??= `${memoryMb}MiB`;
  env.DOTNET_GCHeapHardLimit ??= (memoryMb * 1024 * 1024).toString(16);
  return env;
}

// ---------------------------------------------------------------- launching

export interface Launch { command: string; args: string[]; windowsVerbatimArguments?: boolean }

/** A file that can be run: on Windows any file (PATHEXT decides), elsewhere one with an execute bit. */
const isFileOnDisk = (p: string): boolean => {
  try {
    if (!fs.statSync(p).isFile()) return false;
    if (!isWindows) fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * The full path of a service's program (REQ-SVC-011), or null when it is not
 * found. A path, absolute or relative to `folder`, is used as given; a bare
 * name is looked up in `env`'s PATH. On Windows each candidate is tried with
 * the PATHEXT extensions, so `mvn` is `mvn.cmd`, never Maven's extensionless
 * shell script beside it.
 */
export function findProgram(
  command: string,
  folder: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  isFile: (p: string) => boolean = isFileOnDisk,
): string | null {
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const get = (name: string): string | undefined => {
    if (!win) return env[name];
    const key = Object.keys(env).find((k) => k.toUpperCase() === name);
    return key === undefined ? undefined : env[key];
  };
  const exts = win
    ? (get('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toLowerCase()).filter((e) => e.startsWith('.'))
    : [];
  const variants = (base: string): string[] => {
    if (!win) return [base];
    // A name that already ends in a PATHEXT extension is tried as given first.
    const own = exts.includes(P.extname(base).toLowerCase()) ? [base] : [];
    return [...own, ...exts.map((e) => base + e)];
  };
  const first = (bases: string[]): string | null => {
    for (const b of bases) for (const c of variants(b)) if (isFile(c)) return c;
    return null;
  };
  if (command === '') return null;
  if (P.isAbsolute(command) || /[\\/]/.test(command)) return first([P.resolve(folder, command)]);
  const dirs = (get('PATH') ?? '').split(win ? ';' : ':').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  return first(dirs.map((d) => P.join(d, command)));
}

/**
 * How to start a program without a shell (REQ-SVC-011). `program` is the full
 * path from findProgram. On Windows, npm and npx run as node with npm's own
 * script, and a `.cmd`/`.bat` file runs through cmd.exe by its full path, only
 * when every argument is inert there.
 */
export function launchCommand(program: string, args: readonly string[], platform: NodeJS.Platform = process.platform): Launch | string {
  if (platform !== 'win32') return { command: program, args: [...args] };
  const name = path.win32.basename(program).toLowerCase();
  if (/^(npm|npx)(\.cmd)?$/.test(name)) {
    const tool = name.replace(/\.cmd$/, '');
    const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', `${tool}-cli.js`);
    return { command: process.execPath, args: [cli, ...args] };
  }
  if (!/\.(cmd|bat)$/i.test(program)) return { command: program, args: [...args] };
  if (!cmdSafeArgs(args) || /["%^&|<>]/.test(program)) {
    return 'Refused: an argument contains a character cmd.exe would read as syntax (& | < > ^ % " space or a line break).';
  }
  return { command: 'cmd.exe', args: ['/d', '/s', '/c', `""${program}" ${args.join(' ')}"`], windowsVerbatimArguments: true };
}

/** The last `n` lines of a file ('' when it is missing). */
export function tailLines(file: string, n: number): string {
  try {
    const st = fs.statSync(file);
    const size = Math.min(st.size, 4 * 1024 * 1024);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, st.size - size);
    fs.closeSync(fd);
    const lines = buf.toString('utf-8').replace(/\s+$/, '').split(/\r?\n/);
    return lines.slice(-n).join('\n');
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- stop on exit (REQ-SVC-009)

/** Services this process started: id → process id and project root. */
const owned = new Map<string, { pid: number; root: string }>();
let exitHookInstalled = false;

/** Stop every service this process started when it exits. */
export function stopAllOnExit(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', () => {
    const roots = new Set<string>();
    for (const { pid, root } of owned.values()) {
      killPidTreeSync(pid);
      roots.add(root);
    }
    for (const root of roots) {
      try {
        const mine = new Set([...owned.entries()].filter(([, o]) => o.root === root).map(([, o]) => o.pid));
        writeRecords(root, readRecords(root).filter((r) => !mine.has(r.pid)));
      } catch { /* exiting */ }
    }
    owned.clear();
  });
}

// ---------------------------------------------------------------- start (REQ-SVC-007)

export interface StartOptions {
  root: string;
  memoryMb: number;
  timeoutMs: number;
  /** Extra variables from the agent; they cannot remove the marker. */
  env?: Record<string, string>;
}

export type StartOutcome =
  | { ok: true; status: 'started' | 'already-running'; id: string; port: number; pid: number; url: string; readyBy?: 'http' | 'tcp'; tookMs?: number; logFile: string }
  | { ok: false; message: string };

/** The record of a service id whose process still runs its recorded command line, else null; stale records are removed. */
export async function runningRecord(root: string, id: string): Promise<ServiceRecord | null> {
  const rec = readRecords(root).find((r) => r.id === id);
  if (!rec) return null;
  const line = await processCommandLine(rec.pid);
  if (line !== null && line === rec.commandLine) return rec;
  updateRecords(root, (rs) => rs.filter((r) => !(r.id === id && r.pid === rec.pid)));
  return null;
}

/** Check that a service may take its port (REQ-SVC-006). Null when it may. */
export async function preflightPort(port: number): Promise<string | null> {
  if (!(await portAccepts(port))) return null;
  const owner = await findPortOwner(port);
  const what = owner ? `process ${owner}${await describe(owner)}` : 'another program';
  return `Refused: port ${port} is already in use by ${what}. SpecShip never stops a program it did not start; stop it yourself or start the service on another port.`;
}

async function describe(pid: number): Promise<string> {
  const line = await processCommandLine(pid);
  return line ? ` (${line.length > 120 ? `${line.slice(0, 117)}...` : line})` : '';
}

const starting = new Set<string>();

export async function startService(plan: ServicePlan, opts: StartOptions): Promise<StartOutcome> {
  const key = `${opts.root}\0${plan.id}`;
  if (starting.has(key)) return { ok: false, message: `${plan.id} is already being started.` };
  starting.add(key);
  try {
    return await startUnlocked(plan, opts);
  } finally {
    starting.delete(key);
  }
}

async function startUnlocked(plan: ServicePlan, opts: StartOptions): Promise<StartOutcome> {
  const url = `http://127.0.0.1:${plan.port}`;
  const existing = await runningRecord(opts.root, plan.id);
  if (existing) {
    return { ok: true, status: 'already-running', id: plan.id, port: existing.port, pid: existing.pid, url: `http://127.0.0.1:${existing.port}`, logFile: existing.logFile };
  }
  if (plan.problem) return { ok: false, message: `${plan.id} cannot start: ${plan.problem}` };
  const busy = await preflightPort(plan.port);
  if (busy) return { ok: false, message: busy };
  const env = serviceEnv({ ...plan.env, ...(opts.env ?? {}) }, opts.memoryMb);
  const program = findProgram(plan.command, plan.folder, env);
  if (!program) {
    const where = isWindows ? 'PATH (with the PATHEXT extensions)' : 'PATH';
    return { ok: false, message: `${plan.id} cannot start: the program "${plan.command}" was not found on ${where} or in ${plan.folder}. Install it, add it to PATH, or set services.define.${plan.id}.command in specship.config.json.` };
  }
  const launch = launchCommand(program, plan.args);
  if (typeof launch === 'string') return { ok: false, message: launch };

  const log = logFile(opts.root, plan.id);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  // The log starts with what is run, so a start that fails silently still says what it ran (REQ-SVC-007).
  fs.writeFileSync(log, [
    `$ ${[plan.command, ...plan.args].join(' ')}`,
    `  in ${plan.folder}`,
    `  launched as ${[launch.command, ...launch.args].join(' ')}`,
    '',
  ].join('\n'));
  const fd = fs.openSync(log, 'a');
  const started = Date.now();
  let child: ChildProcess;
  try {
    child = spawn(launch.command, launch.args, {
      cwd: plan.folder,
      env,
      shell: false,
      detached: !isWindows,
      windowsHide: true,
      windowsVerbatimArguments: launch.windowsVerbatimArguments ?? false,
      stdio: ['ignore', fd, fd],
    });
  } catch (e) {
    fs.closeSync(fd);
    return { ok: false, message: `${plan.id} could not start: ${(e as Error).message}` };
  } finally {
    // The child keeps its own copy of the log file.
  }
  fs.closeSync(fd);
  stopAllOnExit();

  let exited: { code: number | null; signal: NodeJS.Signals | null; error?: string } | null = null;
  child.on('exit', (code, signal) => { exited = { code, signal }; });
  child.on('error', (e) => { exited = { code: 127, signal: null, error: e.message }; });
  if (child.pid !== undefined) owned.set(plan.id + '\0' + opts.root, { pid: child.pid, root: opts.root });

  const ready = await waitUntilReady(plan.port, plan.health, () => exited, opts.timeoutMs);
  const tail = (): string => tailLines(log, 30);
  if (ready.kind === 'exited') {
    owned.delete(plan.id + '\0' + opts.root);
    const e = exited as unknown as { code: number | null; signal: string | null; error?: string };
    const how = e.error ? `could not start: ${e.error}` : e.signal ? `was ended by ${e.signal}` : `exited with code ${e.code}`;
    return { ok: false, message: `${plan.id} ${how} before it was ready.\nLast lines of ${log}:\n${tail()}`.trimEnd() };
  }
  if (ready.kind === 'timeout') {
    if (child.pid !== undefined) await killPidTree(child.pid);
    owned.delete(plan.id + '\0' + opts.root);
    return { ok: false, message: `${plan.id} was not ready on port ${plan.port} within ${opts.timeoutMs / 1000} s, its start time limit, and was stopped.\nLast lines of ${log}:\n${tail()}`.trimEnd() };
  }
  child.unref();
  const pid = child.pid!;
  const record: ServiceRecord = {
    id: plan.id, pid, port: plan.port, commandLine: (await processCommandLine(pid)) ?? '',
    command: [plan.command, ...plan.args], folder: plan.folder, logFile: log,
    startedAt: new Date(started).toISOString(), health: plan.health, kind: plan.kind,
  };
  updateRecords(opts.root, (rs) => [...rs.filter((r) => r.id !== plan.id), record]);
  return { ok: true, status: 'started', id: plan.id, port: plan.port, pid, url, readyBy: ready.kind, tookMs: Date.now() - started, logFile: log };
}

/** One HTTP GET on 127.0.0.1; true for a status from 200 to 399. */
function httpOk(port: number, healthPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: healthPath, timeout: 1000 }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 400);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

/**
 * Wait until the service answers on its health address (200..399) or, failing
 * that, accepts TCP connections on its port; or until it exits, or the time
 * limit passes.
 */
export async function waitUntilReady(port: number, healthPath: string, hasExited: () => unknown, timeoutMs: number): Promise<{ kind: 'http' | 'tcp' | 'exited' | 'timeout' }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasExited()) return { kind: 'exited' };
    if (await httpOk(port, healthPath)) return { kind: 'http' };
    if (await portAccepts(port, 300)) {
      // Give a slow health address one more chance once the port is open.
      await sleep(200);
      if (hasExited()) return { kind: 'exited' };
      return { kind: (await httpOk(port, healthPath)) ? 'http' : 'tcp' };
    }
    await sleep(250);
  }
  return { kind: hasExited() ? 'exited' : 'timeout' };
}

// ---------------------------------------------------------------- stop (REQ-SVC-006, REQ-SVC-008)

export interface StopOutcome { id: string; stopped: boolean; message: string }

/** Stop a recorded service if it is still the process SpecShip started; the record is removed either way. */
export async function stopService(root: string, id: string): Promise<StopOutcome> {
  const rec = readRecords(root).find((r) => r.id === id);
  if (!rec) return { id, stopped: false, message: `${id} is not running (SpecShip has no record of starting it).` };
  const line = await processCommandLine(rec.pid);
  const live = new Map<number, string>(line === null ? [] : [[rec.pid, line]]);
  const pids = decideStop([rec], live, id);
  updateRecords(root, (rs) => rs.filter((r) => !(r.id === id && r.pid === rec.pid)));
  owned.delete(id + '\0' + root);
  if (pids.length === 0) {
    const why = line === null ? 'its process has already exited' : `process ${rec.pid} now runs a different command, so it was left alone`;
    return { id, stopped: false, message: `${id} was not stopped: ${why}. Its record was removed.` };
  }
  await killPidTree(rec.pid);
  for (let i = 0; i < 100 && (await portAccepts(rec.port, 200)); i++) await sleep(100);
  const closed = !(await portAccepts(rec.port, 200));
  return { id, stopped: true, message: `${id} stopped (process ${rec.pid}, port ${rec.port}${closed ? ' closed' : ' still answering after 10 s'}).` };
}

// ---------------------------------------------------------------- status (REQ-SVC-008)

export interface StatusEntry {
  id: string;
  state: 'running' | 'stopped' | 'crashed';
  port: number | null;
  pid: number | null;
  kind?: string;
  since?: string;
  logFile?: string;
}

/** Every known service: from the plans and the records. Records of gone processes are reported as crashed and removed. */
export async function serviceStatus(root: string, plans: readonly Pick<ServicePlan, 'id' | 'port' | 'kind'>[]): Promise<StatusEntry[]> {
  const records = readRecords(root);
  const out: StatusEntry[] = [];
  const gone: ServiceRecord[] = [];
  for (const rec of records) {
    const line = await processCommandLine(rec.pid);
    if (line !== null && line === rec.commandLine) {
      out.push({ id: rec.id, state: 'running', port: rec.port, pid: rec.pid, kind: rec.kind, since: rec.startedAt, logFile: rec.logFile });
    } else {
      gone.push(rec);
      out.push({ id: rec.id, state: 'crashed', port: rec.port, pid: null, kind: rec.kind, logFile: rec.logFile });
    }
  }
  if (gone.length) updateRecords(root, (rs) => rs.filter((r) => !gone.some((g) => g.id === r.id && g.pid === r.pid)));
  for (const p of plans) {
    if (!out.some((e) => e.id === p.id)) out.push({ id: p.id, state: 'stopped', port: p.port, pid: null, kind: p.kind });
  }
  return out;
}
