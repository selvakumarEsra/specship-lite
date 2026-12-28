/**
 * MCPCONN-DOC — the MCP session survives losing the shared daemon, and the
 * doctor boot check never starts or uses that daemon. Real `serve --mcp`
 * session processes against real daemons, plus fake daemons on the project's
 * socket where a test must control exactly when the daemon goes away.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawn, type ChildProcess } from 'child_process';
import { getDaemonPidPath, getDaemonSocketPath, decodeLockInfo } from '../src/mcp/daemon-paths';
import { SpecShipPackageVersion } from '../src/mcp/version';
import { DAEMON_LOST_MESSAGE } from '../src/mcp/proxy';
import { probeMcpBoot } from '../src/health/smoke-check';

const BIN = path.resolve(__dirname, '..', 'dist', 'bin', 'specship.js');
const T = 90_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let root: string;
let origCwd: string;
const cleanup: (() => void)[] = [];

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const daemonPid = (): number | null => {
  try { return decodeLockInfo(fs.readFileSync(getDaemonPidPath(root), 'utf8'))?.pid ?? null; } catch { return null; }
};
async function waitFor<V>(get: () => V | null | undefined | false, ms = 15_000): Promise<V> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const v = get();
    if (v) return v;
  }
  throw new Error('timed out waiting');
}
function killDaemon(): number {
  const pid = daemonPid();
  if (!pid) throw new Error('no daemon running');
  process.kill(pid, 'SIGKILL');
  return pid;
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-dl-')));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  fs.writeFileSync(path.join(root, 'index.ts'), 'export function hello(): string { return "hi"; }\n');
  // count.js records each run, then never listens: a call that stays in flight.
  fs.writeFileSync(path.join(root, 'count.js'), "require('fs').appendFileSync(process.env.RUNS, process.pid + '\\n'); setInterval(() => {}, 1000);\n");
  execFileSync(process.execPath, ['--liftoff-only', BIN, 'init'], { cwd: root, stdio: 'ignore', env: { ...process.env, SPECSHIP_NO_DAEMON: '1' } });
  origCwd = process.cwd();
});

afterEach(() => {
  for (const c of cleanup.splice(0).reverse()) { try { c(); } catch { /* best effort */ } }
  const pid = daemonPid();
  if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  process.chdir(origCwd);
  fs.rmSync(root, { recursive: true, force: true });
});

/** A real session process (proxy mode) with a JSON-RPC client. */
function session(): { proc: ChildProcess; request: (method: string, params?: unknown) => Promise<any>; stderr: () => string } {
  const env = { ...process.env, SPECSHIP_DAEMON_IDLE_TIMEOUT_MS: '3000' };
  delete env.SPECSHIP_NO_DAEMON;
  const proc = spawn(process.execPath, ['--liftoff-only', BIN, 'serve', '--mcp'], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
  cleanup.push(() => proc.kill('SIGKILL'));
  let out = '';
  let err = '';
  const waiters = new Map<number, (m: any) => void>();
  proc.stdout!.on('data', (d) => {
    out += d;
    let i;
    while ((i = out.indexOf('\n')) !== -1) {
      const line = out.slice(0, i);
      out = out.slice(i + 1);
      try { const m = JSON.parse(line); waiters.get(m.id)?.(m); } catch { /* not a message */ }
    }
  });
  proc.stderr!.on('data', (d) => (err += d));
  let id = 1;
  const send = (m: Record<string, unknown>): void => { proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n'); };
  const request = (method: string, params?: unknown): Promise<any> => new Promise((resolve) => {
    const n = id++;
    waiters.set(n, resolve);
    send({ id: n, method, params });
  });
  void request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'gemini-cli-mcp-client', version: '0' } });
  send({ method: 'notifications/initialized' });
  return { proc, request, stderr: () => err };
}

const callTool = (s: ReturnType<typeof session>, name: string, args: Record<string, unknown> = {}): Promise<any> =>
  s.request('tools/call', { name, arguments: args });

/** A fake daemon on the project's socket: `onConnect` decides what each connection gets. */
async function fakeDaemon(onConnect: (socket: net.Socket, n: number) => void): Promise<{ connections: () => number }> {
  const socketPath = getDaemonSocketPath(root);
  try { fs.unlinkSync(socketPath); } catch { /* none */ }
  let n = 0;
  const server = net.createServer((socket) => { n++; onConnect(socket, n); });
  await new Promise<void>((r) => server.listen(socketPath, r));
  cleanup.push(() => server.close());
  return { connections: () => n };
}
const hello = (socket: net.Socket, version = SpecShipPackageVersion): void => {
  socket.write(JSON.stringify({ specship: version, pid: process.pid, socketPath: '', protocol: 1 }) + '\n');
};

async function reqMcpconn001A1(): Promise<void> {
  const s = session();
  const first = await callTool(s, 'specship_status');
  expect(first.error).toBeUndefined();
  const lost = killDaemon();
  await waitFor(() => !alive(lost));
  const after = await callTool(s, 'specship_status');
  expect(after.error).toBeUndefined();
  expect(after.result.isError).toBeFalsy();
  expect(s.proc.exitCode).toBeNull();
  const replacement = await waitFor(() => { const p = daemonPid(); return p && p !== lost ? p : null; });
  expect(alive(replacement)).toBe(true);
  expect(s.stderr()).toContain('Lost the shared daemon; reconnecting.');
}

async function reqMcpconn001A2(): Promise<void> {
  const runs = path.join(root, 'runs.txt');
  const s = session();
  await callTool(s, 'specship_status');
  const pending = callTool(s, 'specship_yolo_service_start', {
    command: ['node', 'count.js'], id: 'slow', port: 45999, timeoutSeconds: 60, env: { RUNS: runs },
  });
  const runPids = await waitFor(() => fs.existsSync(runs) && fs.readFileSync(runs, 'utf8').trim().split('\n'));
  cleanup.push(() => { for (const p of runPids) try { process.kill(Number(p), 'SIGKILL'); } catch { /* gone */ } });
  killDaemon();
  const answer = await pending;
  expect(answer.error?.message).toBe(DAEMON_LOST_MESSAGE);
  // Never re-sent: the replacement daemon answers new calls, and the service ran once.
  expect((await callTool(s, 'specship_status')).error).toBeUndefined();
  await sleep(1500);
  expect(fs.readFileSync(runs, 'utf8').trim().split('\n')).toHaveLength(1);
}

async function reqMcpconn001A3(): Promise<void> {
  // The first daemon is lost after the handshake; afterwards only a daemon of
  // another version answers, which a session never uses.
  await fakeDaemon((socket, n) => {
    if (n === 1) { hello(socket); setTimeout(() => socket.destroy(), 300); } else hello(socket, '0.0.0-other');
  });
  const s = session();
  await waitFor(() => s.stderr().includes('serving this session in-process'));
  const r = await callTool(s, 'specship_status');
  expect(r.error).toBeUndefined();
  expect(r.result.content[0].text).toMatch(/SpecShip|index|nodes/i);
  expect(s.proc.exitCode).toBeNull();
}

async function reqMcpconn001A4(): Promise<void> {
  // Every daemon is lost right after its hello.
  const fake = await fakeDaemon((socket) => { hello(socket); setTimeout(() => socket.destroy(), 100); });
  const s = session();
  await waitFor(() => s.stderr().includes('Lost the shared daemon 3 times in 10 minutes'));
  await sleep(1000);
  expect(fake.connections()).toBe(3);
  expect(daemonPid()).toBeNull();
  const r = await callTool(s, 'specship_status');
  expect(r.error).toBeUndefined();
  expect(r.result.isError).toBeFalsy();
}

async function reqMcpconn001A5(): Promise<void> {
  const s = session();
  await callTool(s, 'specship_status');
  s.proc.stdin!.end();
  const code = await new Promise<number | null>((r) => s.proc.once('exit', (c) => r(c)));
  expect(code).toBe(0);
}

async function reqMcpconn002A1(): Promise<void> {
  process.chdir(root);
  expect(await probeMcpBoot({ binPath: BIN, timeoutMs: 20_000 })).toBe(true);
  await sleep(1500);
  expect(fs.existsSync(getDaemonPidPath(root))).toBe(false);
  expect(fs.existsSync(getDaemonSocketPath(root))).toBe(false);
}

describe.skipIf(process.platform === 'win32')('MCP session and the shared daemon (MCPCONN-DOC)', () => {
  it('REQ-MCPCONN-001.A1: after the daemon is killed the next call is answered', reqMcpconn001A1, T);
  it('REQ-MCPCONN-001.A2: a call in flight gets an error saying to call again, and is not re-run', reqMcpconn001A2, T);
  it('REQ-MCPCONN-001.A3: with no usable daemon the session answers calls itself', reqMcpconn001A3, T);
  it('REQ-MCPCONN-001.A4: after three losses in ten minutes the session stops reconnecting', reqMcpconn001A4, T);
  it('REQ-MCPCONN-001.A5: closing the input still ends the session', reqMcpconn001A5, T);
  it('REQ-MCPCONN-002.A1: the doctor boot check leaves no daemon behind', reqMcpconn002A1, T);
});
