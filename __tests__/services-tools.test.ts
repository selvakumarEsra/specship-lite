/**
 * SVC-DOC — the yolo service tools end to end: the real ToolHandler starting
 * real small services (Node, Python), a fake Docker on the PATH, real PNG
 * files, and a real `specship serve --mcp` process for stop-on-exit.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as net from 'net';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'child_process';
import { ToolHandler, tools } from '../src/mcp/tools';
import { loadServiceRules } from '../src/services/policy';
import { readRecords, writeRecords, isAlive, findProgram, launchCommand } from '../src/services/manager';
import { encodePng, decodePng, type Image } from '../src/services/png';
import { ReadOnlySpecShipTools, YoloServiceReadTools, YoloServiceRunTools } from '../src/mcp/readonly-tools';
import { renderGeminiPolicyToml, renderGeminiAdminPolicyToml } from '../src/installer/targets/gemini';

const POSIX = process.platform !== 'win32';
const SPECSHIP_BIN = path.resolve(__dirname, '..', 'dist', 'bin', 'specship.js');
const HAS_PYTHON = spawnSync('python3', ['--version']).status === 0;
const T = 90_000;

let base: string;
let repo: string;
let origCwd: string;
const origEnv = { ...process.env };
const cleanup: (() => void)[] = [];

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const write = (rel: string, body: string | Buffer, mode?: number): string => {
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, mode ? { mode } : undefined);
  return file;
};
const config = (services: Record<string, unknown>): void => { write('specship.config.json', JSON.stringify({ services }, null, 2)); };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

async function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.setTimeout(500, () => { s.destroy(); resolve(false); });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

async function waitDead(pid: number, ms = 10_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (!isAlive(pid)) return true;
  return !isAlive(pid);
}

const SERVER_JS = `
const http = require('http');
const fs = require('fs');
const port = Number(process.env.PORT);
if (process.env.CHILD_PID_FILE) {
  const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  fs.writeFileSync(process.env.CHILD_PID_FILE, String(c.pid));
}
for (let i = 0; i < Number(process.env.LINES || 0); i++) console.log('line ' + i);
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const json = (v) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (req.url === '/health') return json({ status: 'UP' });
    if (req.url === '/env') return json({ marker: process.env.SPECSHIP_AGENT_TOOL, ci: process.env.CI, browser: process.env.BROWSER, nodeOptions: process.env.NODE_OPTIONS, argv: process.argv.slice(2) });
    if (req.url === '/big') return res.end('x'.repeat(1024 * 1024));
    if (req.url === '/redirect') { res.writeHead(302, { Location: 'http://example.com/' }); return res.end(); }
    if (req.url === '/echo') return json({ method: req.method, type: req.headers['content-type'], body: body ? JSON.parse(body) : null });
    if (req.url.startsWith('/api')) return res.end('backend:' + req.url);
    res.statusCode = 404; res.end('not found');
  });
}).listen(port, '127.0.0.1', () => console.log('listening on ' + port));
`;

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-svc-tools-')));
  repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 'T');
  git(repo, 'config', 'commit.gpgsign', 'false');
  write('server.js', SERVER_JS);
  write('crash.js', "console.log('boom'); process.exit(3);\n");
  write('never.js', "require('fs').writeFileSync(process.env.PID_FILE, String(process.pid)); setInterval(() => {}, 1000);\n");
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'feat: first');
  origCwd = process.cwd();
  process.chdir(repo);
});

afterEach(async () => {
  await call('service_stop').catch(() => undefined);
  for (const r of readRecords(repo)) { try { process.kill(-r.pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const c of cleanup.splice(0)) { try { c(); } catch { /* best effort */ } }
  process.chdir(origCwd);
  process.env = { ...origEnv };
  fs.rmSync(base, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean; json: () => any }> {
  const res = await new ToolHandler(null).execute(`specship_yolo_${name}`, args);
  const text = res.content.map((c) => c.text).join('\n');
  return { text, isError: res.isError === true, json: () => JSON.parse(res.content[0]!.text) };
}

/** Declare `id` as `node server.js` on a free port; returns the port. */
async function declare(define: Record<string, Record<string, unknown>> = {}): Promise<Record<string, number>> {
  const ports: Record<string, number> = {};
  const full: Record<string, unknown> = {};
  for (const [id, def] of Object.entries(define)) {
    ports[id] = (def.port as number | undefined) ?? (await freePort());
    full[id] = { folder: '.', command: ['node', 'server.js'], health: '/health', ...def, port: ports[id] };
  }
  config({ define: full });
  return ports;
}

// ------------------------------------------------------------------ REQ-SVC-001

async function reqSvc001A1(): Promise<void> {
  write('api/package.json', JSON.stringify({ name: 'api', dependencies: { express: '4' }, main: 'server.js' }));
  const out = (await call('service_detect')).json();
  expect(out.folder).toBe(repo);
  expect(out.services.map((s: { id: string }) => s.id)).toEqual(['api']);
}

async function reqSvc001A2(): Promise<void> {
  const outside = path.join(base, 'other');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'compose.yaml'), 'services: {}');
  fs.writeFileSync(path.join(outside, 'x.png'), encodePng(solid(2, 2, [0, 0, 0, 255])));
  fs.mkdirSync(path.join(outside, 'dist'));
  fs.symlinkSync(path.join(outside, 'dist'), path.join(repo, 'dist-link'));
  const cases: [string, Record<string, unknown>][] = [
    ['service_detect', { projectPath: outside }],
    ['docker_compose', { action: 'up', file: '../other/compose.yaml' }],
    ['bundle_size', { outDir: 'dist-link' }],
    ['visual_diff', { before: '../other/x.png', after: '../other/x.png' }],
  ];
  for (const [tool, args] of cases) {
    const r = await call(tool, args);
    expect(r.isError, tool).toBe(true);
    expect(r.text, tool).toContain(outside);
  }
}

// ------------------------------------------------------------------ REQ-SVC-004

async function reqSvc004A1(): Promise<void> {
  write('backend/package.json', JSON.stringify({ name: 'b', dependencies: { express: '4' } }));
  config({ define: { backend: { port: 8181 }, worker: { folder: '.', command: ['node', 'server.js'], port: 9123 } } });
  const out = (await call('service_detect')).json();
  const byId = Object.fromEntries(out.services.map((s: { id: string }) => [s.id, s]));
  expect(byId.backend.port).toBe(8181);
  expect(byId.backend.env.PORT).toBe('8181');
  expect(byId.worker).toMatchObject({ port: 9123, source: 'declared', command: ['node', 'server.js'] });
}

async function reqSvc004A2(): Promise<void> {
  await declare({ api: {}, web: { dependsOn: ['api'] } });
  const r = await call('service_start');
  expect(r.isError, r.text).toBe(false);
  expect(r.json().started.map((s: { id: string }) => s.id)).toEqual(['api', 'web']);
  const stopped = await call('service_stop');
  expect(stopped.text.split('\n').map((l) => l.split(' ')[0])).toEqual(['web', 'api']);
}

async function reqSvc004A3(): Promise<void> {
  await declare({ a: { dependsOn: ['b'] }, b: { dependsOn: ['a'] } });
  const loop = await call('service_start');
  expect(loop.isError).toBe(true);
  expect(loop.text).toMatch(/a, b form a loop/);
  await declare({ web: { dependsOn: ['nope'] } });
  expect((await call('service_start')).text).toMatch(/web → nope/);
  expect(readRecords(repo)).toEqual([]);
}

async function reqSvc004A4(): Promise<void> {
  config({ define: { bad: { folder: '../outside', command: ['node'], port: 1 }, port: { folder: '.', command: ['node'], port: 70000 } } });
  const r = await call('service_detect');
  expect(r.isError).toBe(false);
  expect(r.json().services).toEqual([]);
  expect(r.text).toMatch(/Configuration warning: specship\.config\.json: services\.define\.bad: folder/);
  expect(r.text).toContain('services.define.port');
}

// ------------------------------------------------------------------ REQ-SVC-005

async function reqSvc005A1(): Promise<void> {
  const port = await freePort();
  const r = await call('service_start', { command: ['node', 'server.js'], id: 'mock-api', port, health: '/health' });
  expect(r.isError, r.text).toBe(false);
  expect(r.json()).toMatchObject({ status: 'started', id: 'mock-api', port, readyBy: 'http' });
}

async function reqSvc005A2(): Promise<void> {
  write('api/package.json', JSON.stringify({ name: 'api', dependencies: { express: '4' } }));
  const port = await freePort();
  for (const [command, id] of [[['bash', '-c', 'node server.js'], 'x'], [['node', '-e', 'require("./server")'], 'x'], [['npm', 'publish'], 'x'], [['../outside/run'], 'x'], [['node', 'server.js'], 'api']] as const) {
    const r = await call('service_start', { command, id, port });
    expect(r.isError, command.join(' ')).toBe(true);
    expect(r.text).toMatch(/^Refused/);
  }
  expect(await accepts(port)).toBe(false);
  expect(readRecords(repo)).toEqual([]);
}

// ------------------------------------------------------------------ REQ-SVC-006

async function reqSvc006A1(): Promise<void> {
  const port = await freePort();
  const other = net.createServer().listen(port, '127.0.0.1');
  cleanup.push(() => other.close());
  await new Promise((r) => other.once('listening', r));
  await declare({ api: { port } });
  const r = await call('service_start', { id: 'api' });
  expect(r.isError).toBe(true);
  expect(r.text).toContain(`port ${port} is already in use by process ${process.pid}`);
  expect(other.listening).toBe(true);
}

async function reqSvc006A2(): Promise<void> {
  const { api } = await declare({ api: {} });
  const first = (await call('service_start', { id: 'api' })).json();
  const second = await call('service_start', { id: 'api' });
  expect(second.isError).toBe(false);
  expect(second.json()).toMatchObject({ status: 'already-running', port: api, pid: first.pid });
  expect(readRecords(repo)).toHaveLength(1);
}

async function reqSvc006A3(): Promise<void> {
  const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  cleanup.push(() => sleeper.kill('SIGKILL'));
  writeRecords(repo, [{ id: 'ghost', pid: sleeper.pid!, port: 1, commandLine: 'something else entirely', command: ['x'], folder: repo, logFile: '', startedAt: '', health: '/', kind: 'custom' }]);
  const r = await call('service_stop', { id: 'ghost' });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/different command, so it was left alone/);
  expect(isAlive(sleeper.pid!)).toBe(true);
  expect(readRecords(repo)).toEqual([]);
}

// ------------------------------------------------------------------ REQ-SVC-007

async function reqSvc007A1(): Promise<void> {
  const { api } = await declare({ api: {} });
  const r = await call('service_start', { id: 'api' });
  expect(r.isError, r.text).toBe(false);
  const out = r.json();
  expect(out).toMatchObject({ status: 'started', id: 'api', port: api, readyBy: 'http', url: `http://127.0.0.1:${api}` });
  expect(isAlive(out.pid)).toBe(true);
  expect(out.logFile).toBe(path.join(repo, '.specship', 'services', 'api.log'));
  expect(out.tookMs).toBeGreaterThanOrEqual(0);
}

async function reqSvc007A2(): Promise<void> {
  const port = await freePort();
  const r = await call('service_start', { command: ['python3', '-m', 'http.server', String(port), '--bind', '127.0.0.1'], id: 'py', port, health: '/no-such-health' });
  expect(r.isError, r.text).toBe(false);
  expect(r.json()).toMatchObject({ status: 'started', readyBy: 'tcp' });
}

async function reqSvc007A3(): Promise<void> {
  await declare({ api: { command: ['node', 'crash.js'] } });
  const r = await call('service_start', { id: 'api' });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/exited with code 3 before it was ready/);
  expect(r.text).toContain('boom');
}

async function reqSvc007A5(): Promise<void> {
  write('silent.js', 'process.exit(1);\n');
  await declare({ api: { command: ['node', 'silent.js'] } });
  const r = await call('service_start', { id: 'api' });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/exited with code 1 before it was ready/);
  expect(r.text).toContain('$ node silent.js');
  expect(r.text).toContain(`in ${repo}`);
  expect(r.text).toMatch(/launched as \S*node\S* silent\.js/);
}

async function reqSvc007A4(): Promise<void> {
  const pidFile = path.join(base, 'never.pid');
  await declare({ api: { command: ['node', 'never.js'], env: { PID_FILE: pidFile } } });
  const started = Date.now();
  const r = await call('service_start', { id: 'api', timeoutSeconds: 5 });
  expect(Date.now() - started).toBeLessThan(9000);
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/within 5 s, its start time limit/);
  expect(await waitDead(Number(fs.readFileSync(pidFile, 'utf8')))).toBe(true);
}

// ------------------------------------------------------------------ REQ-SVC-008

async function reqSvc008A1(): Promise<void> {
  const childFile = path.join(base, 'child.pid');
  const { api } = await declare({ api: { env: { CHILD_PID_FILE: childFile } } });
  const pid = (await call('service_start', { id: 'api' })).json().pid;
  const child = Number(fs.readFileSync(childFile, 'utf8'));
  expect(isAlive(child)).toBe(true);
  const r = await call('service_stop', { id: 'api' });
  expect(r.isError, r.text).toBe(false);
  expect(await waitDead(pid)).toBe(true);
  expect(await waitDead(child)).toBe(true);
  expect(await accepts(api)).toBe(false);
}

async function reqSvc008A2(): Promise<void> {
  await declare({ good: {}, bad: { command: ['node', 'crash.js'], dependsOn: ['good'] } });
  const r = await call('service_start');
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/^bad failed to start/);
  const status = (await call('service_status')).json().services;
  expect(status.find((s: { id: string }) => s.id === 'good').state).toBe('running');
  expect(status.find((s: { id: string }) => s.id === 'bad').state).toBe('stopped');
}

async function reqSvc008A3(): Promise<void> {
  await declare({ api: { env: { LINES: '3000' } } });
  await call('service_start', { id: 'api' });
  await sleep(300);
  const logs = await call('service_logs', { id: 'api', lines: 5000 });
  expect(logs.text.split('\n')).toHaveLength(2000);
  expect((await call('service_logs', { id: 'api' })).text.split('\n')).toHaveLength(100);
  const never = await call('service_logs', { id: 'other' });
  expect(never.isError).toBe(true);
  expect(never.text).toMatch(/no log/);
}

// ------------------------------------------------------------------ REQ-SVC-009

/** A real `specship serve --mcp` in direct mode, and a way to call one tool. */
function mcpServer(): { proc: ChildProcess; call: (name: string, args: Record<string, unknown>) => Promise<any> } {
  // --liftoff-only up front: specship.js otherwise re-executes itself, and the
  // test must signal the process that runs the tools.
  const proc = spawn(process.execPath, ['--liftoff-only', SPECSHIP_BIN, 'serve', '--mcp'], { cwd: repo, env: { ...process.env, SPECSHIP_NO_DAEMON: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
  cleanup.push(() => proc.kill('SIGKILL'));
  let buf = '';
  const waiters = new Map<number, (v: any) => void>();
  proc.stdout!.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        const m = JSON.parse(line);
        waiters.get(m.id)?.(m);
      } catch { /* not a message */ }
    }
  });
  let id = 1;
  const send = (m: Record<string, unknown>): void => { proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n'); };
  send({ id: id++, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
  send({ method: 'notifications/initialized' });
  return {
    proc,
    call: (name, args) => new Promise((resolve) => {
      const n = id++;
      waiters.set(n, (m) => resolve(m.result));
      send({ id: n, method: 'tools/call', params: { name, arguments: args } });
    }),
  };
}

async function startViaServer(): Promise<{ server: ReturnType<typeof mcpServer>; pid: number; child: number; port: number }> {
  const port = await freePort();
  const childFile = path.join(base, `child-${port}.pid`);
  const server = mcpServer();
  const res = await server.call('specship_yolo_service_start', { command: ['node', 'server.js'], id: 'svc', port, health: '/health', env: { CHILD_PID_FILE: childFile } });
  expect(res.isError, res.content[0].text).toBeFalsy();
  const pid = JSON.parse(res.content[0].text).pid;
  return { server, pid, child: Number(fs.readFileSync(childFile, 'utf8')), port };
}

const exited = (p: ChildProcess): Promise<void> => new Promise((r) => (p.exitCode !== null || p.signalCode !== null ? r() : p.once('exit', () => r())));

async function reqSvc009A1(): Promise<void> {
  const { server, pid, child, port } = await startViaServer();
  server.proc.stdin!.end();
  await exited(server.proc);
  expect(await waitDead(pid)).toBe(true);
  expect(await waitDead(child)).toBe(true);
  expect(await accepts(port)).toBe(false);
  expect(readRecords(repo)).toEqual([]);
}

async function reqSvc009A2(): Promise<void> {
  const { server, pid, child } = await startViaServer();
  server.proc.kill('SIGTERM');
  await exited(server.proc);
  expect(await waitDead(pid)).toBe(true);
  expect(await waitDead(child)).toBe(true);
}

async function reqSvc009A3(): Promise<void> {
  const { server, pid, port } = await startViaServer();
  server.proc.kill('SIGKILL');
  await exited(server.proc);
  await sleep(300);
  expect(isAlive(pid)).toBe(true);
  const status = (await call('service_status')).json().services;
  expect(status).toContainEqual(expect.objectContaining({ id: 'svc', state: 'running', pid, port }));
  const stop = await call('service_stop', { id: 'svc' });
  expect(stop.isError, stop.text).toBe(false);
  expect(await waitDead(pid)).toBe(true);
  // A record whose process has gone is not stopped and is removed.
  writeRecords(repo, [{ id: 'gone', pid, port, commandLine: 'x', command: ['x'], folder: repo, logFile: '', startedAt: '', health: '/', kind: 'custom' }]);
  const gone = await call('service_stop', { id: 'gone' });
  expect(gone.text).toMatch(/already exited/);
  expect(readRecords(repo)).toEqual([]);
}

// ------------------------------------------------------------------ REQ-SVC-010, REQ-SVC-011

async function reqSvc010A1(): Promise<void> {
  process.env.NODE_OPTIONS = '--no-deprecation';
  const { api } = await declare({ api: {} });
  await call('service_start', { id: 'api' });
  const env = (await call('http_request', { url: `http://127.0.0.1:${api}/env` })).json().body;
  expect(env).toMatchObject({ marker: '1', ci: 'true', browser: 'none' });
  expect(env.nodeOptions).toContain('--no-deprecation');
  expect(env.nodeOptions).toContain('--max-old-space-size=512');
}

async function reqSvc010A2(): Promise<void> {
  const { api } = await declare({ api: {} });
  await call('service_start', { id: 'api', env: { SPECSHIP_AGENT_TOOL: '', CI: 'false' } });
  const env = (await call('http_request', { url: `http://127.0.0.1:${api}/env` })).json().body;
  expect(env).toMatchObject({ marker: '1', ci: 'true' });
  const approve = await call('service_start', { command: ['node', SPECSHIP_BIN, 'approve'], id: 'approver', port: await freePort() });
  expect(approve.isError).toBe(true);
  expect(approve.text).toMatch(/refused: it is running inside a coding agent's shell/);
}

async function reqSvc011A1(): Promise<void> {
  const { api } = await declare({ api: { command: ['node', 'server.js', 'x; echo injected'] } });
  await call('service_start', { id: 'api' });
  const env = (await call('http_request', { url: `http://127.0.0.1:${api}/env` })).json().body;
  expect(env.argv).toEqual(['x; echo injected']);
  expect(fs.readFileSync(path.join(repo, '.specship', 'services', 'api.log'), 'utf8')).not.toMatch(/^injected$/m);
}

/** Windows lookup and launch, decided without Windows: a fake file system. */
async function reqSvc011A3(): Promise<void> {
  const W = path.win32;
  const bin = 'C:\\Program Files\\apache-maven\\bin';
  const files = new Set([W.join(bin, 'mvn'), W.join(bin, 'mvn.cmd'), 'C:\\Windows\\System32\\cmd.exe', 'C:\\svc\\app\\mvnw.cmd']);
  const has = (p: string): boolean => files.has(p);
  const env = { Path: `C:\\Windows\\System32;"${bin}"`, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  const mvn = findProgram('mvn', 'C:\\svc\\app', env, 'win32', has);
  expect(mvn).toBe(W.join(bin, 'mvn.cmd'));
  expect(findProgram('mvn.cmd', 'C:\\svc\\app', env, 'win32', has)).toBe(W.join(bin, 'mvn.cmd'));
  expect(findProgram('mvnw', 'C:\\svc\\app', env, 'win32', has)).toBeNull();
  expect(findProgram('.\\mvnw', 'C:\\svc\\app', env, 'win32', has)).toBe('C:\\svc\\app\\mvnw.cmd');
  expect(findProgram('mvn', 'C:\\svc\\app', { PATH: `C:\\Windows\\System32;${bin}` }, 'win32', has)).toBe(W.join(bin, 'mvn.cmd'));
  const args = ['-B', 'spring-boot:run', '-Dspring-boot.run.arguments=--server.port=8080'];
  expect(launchCommand(mvn!, args, 'win32')).toEqual({
    command: 'cmd.exe',
    args: ['/d', '/s', '/c', `""${bin}\\mvn.cmd" -B spring-boot:run -Dspring-boot.run.arguments=--server.port=8080"`],
    windowsVerbatimArguments: true,
  });
  // REQ-SVC-011.A2: an argument cmd.exe would read as syntax is refused.
  expect(launchCommand(mvn!, ['-Dx=a&b'], 'win32')).toMatch(/^Refused/);
  // An .exe starts directly.
  expect(launchCommand('C:\\Go\\bin\\go.exe', ['run', '.'], 'win32')).toEqual({ command: 'C:\\Go\\bin\\go.exe', args: ['run', '.'] });
}

async function reqSvc011A4(): Promise<void> {
  await declare({ api: { command: ['no-such-program-xyz', 'run'] } });
  const r = await call('service_start', { id: 'api' });
  expect(r.isError).toBe(true);
  expect(r.text).toContain('the program "no-such-program-xyz" was not found');
  expect(fs.existsSync(path.join(repo, '.specship', 'services', 'api.log'))).toBe(false);
  expect(readRecords(repo)).toEqual([]);
}

// ------------------------------------------------------------------ REQ-SVC-012

async function reqSvc012A1(): Promise<void> {
  const { api } = await declare({ api: {} });
  await call('service_start', { id: 'api' });
  const r = (await call('http_request', { url: `http://localhost:${api}/health` })).json();
  expect(r).toMatchObject({ status: 200, body: { status: 'UP' }, truncated: false });
}

async function reqSvc012A2(): Promise<void> {
  for (const url of ['https://example.com/', 'http://169.254.169.254/', 'file:///etc/passwd']) {
    const r = await call('http_request', { url });
    expect(r.isError, url).toBe(true);
    expect(r.text).toMatch(/^Refused/);
  }
}

async function reqSvc012A3(): Promise<void> {
  const { api } = await declare({ api: {} });
  await call('service_start', { id: 'api' });
  const big = (await call('http_request', { url: `http://127.0.0.1:${api}/big` })).json();
  expect(big.truncated).toBe(true);
  expect(big.body).toHaveLength(256 * 1024);
  expect(big.note).toMatch(/cut at 256 KB/);
  const redirect = (await call('http_request', { url: `http://127.0.0.1:${api}/redirect` })).json();
  expect(redirect.status).toBe(302);
  expect(redirect.headers.location).toBe('http://example.com/');
}

async function reqSvc012A4(): Promise<void> {
  const { api } = await declare({ api: {} });
  await call('service_start', { id: 'api' });
  const r = (await call('http_request', { url: `http://127.0.0.1:${api}/echo`, graphql: { query: '{ me { id } }', variables: { a: 1 } } })).json();
  expect(r.body).toEqual({ method: 'POST', type: 'application/json', body: { query: '{ me { id } }', variables: { a: 1 } } });
}

// ------------------------------------------------------------------ REQ-SVC-013

const VITE = `import { defineConfig } from 'vite'
export default defineConfig({
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:8080', changeOrigin: true },
      '/auth': 'http://127.0.0.1:8080',
      '/cdn': 'https://cdn.example.com:8443',
    },
  },
})
`;

function proxyProject(): void {
  write('api/package.json', JSON.stringify({ name: 'api', dependencies: { express: '4' } }));
  write('web/package.json', JSON.stringify({ name: 'web', dependencies: { react: '18' } }));
  write('web/vite.config.ts', VITE);
  config({ define: { api: { port: 8181 } } });
}

async function reqSvc013A1(): Promise<void> {
  proxyProject();
  const r = await call('proxy_check');
  expect(r.isError, r.text).toBe(false);
  const out = r.json();
  expect(out.backendPort).toBe(8181);
  expect(out.mismatched).toBe(2);
  expect(out.routes.find((x: { route: string }) => x.route === '/cdn').matches).toBe(true);
  expect(fs.readFileSync(path.join(repo, 'web/vite.config.ts'), 'utf8')).toBe(VITE);
}

async function reqSvc013A2(): Promise<void> {
  proxyProject();
  const r = await call('proxy_check', { align: true });
  expect(r.json().aligned).toHaveLength(2);
  const after = fs.readFileSync(path.join(repo, 'web/vite.config.ts'), 'utf8');
  expect(after).toBe(VITE.replace("'http://localhost:8080'", "'http://localhost:8181'").replace("'http://127.0.0.1:8080'", "'http://127.0.0.1:8181'"));
  expect(after).toContain('https://cdn.example.com:8443');
}

async function reqSvc013A3(): Promise<void> {
  write('cra/package.json', JSON.stringify({ name: 'cra', dependencies: { 'react-scripts': '5', react: '18' } }));
  const r = await call('proxy_check', { id: 'cra', targetPort: 8080 });
  expect(r.isError).toBe(true);
  expect(r.text).toContain('vite.config.*');
  expect(r.text).toContain('proxy.conf.json');
}

// ------------------------------------------------------------------ REQ-SVC-014, REQ-SVC-015

function fakeDocker(): string {
  const bin = path.join(base, 'bin');
  const log = path.join(base, 'docker.log');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh
echo "$*" >> "${log}"
case "$1" in
  ps) echo '{"ID":"abc","Names":"api-1","Image":"api:latest","State":"running","Status":"Up 2 minutes","Ports":"0.0.0.0:8080->8080/tcp"}';;
  logs) echo "log of $*";;
  compose) echo "compose ran: $*";;
esac
`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${origEnv.PATH}`;
  return log;
}

async function reqSvc014A1(): Promise<void> {
  const log = fakeDocker();
  const status = (await call('docker_status')).json();
  expect(status.containers).toEqual([{ name: 'api-1', image: 'api:latest', state: 'running', status: 'Up 2 minutes', ports: '0.0.0.0:8080->8080/tcp', id: 'abc' }]);
  const logs = await call('docker_logs', { container: 'api-1' });
  expect(logs.text).toBe('log of logs --tail 100 api-1');
  expect(fs.readFileSync(log, 'utf8')).toContain('ps --format {{json .}}');
}

async function reqSvc014A2(): Promise<void> {
  const log = fakeDocker();
  for (const container of ['--privileged', 'a;b', '']) {
    const r = await call('docker_logs', { container });
    expect(r.isError, container).toBe(true);
    expect(r.text).toMatch(/^Refused/);
  }
  expect(fs.existsSync(log)).toBe(false);
  process.env.PATH = '/nonexistent';
  const missing = await call('docker_status');
  expect(missing.isError).toBe(true);
  expect(missing.text).toMatch(/Docker is not installed/);
}

async function reqSvc015A1(): Promise<void> {
  fakeDocker();
  const file = write('compose.yaml', 'services: {}\n');
  const r = await call('docker_compose', { action: 'up' });
  expect(r.isError, r.text).toBe(false);
  expect(r.text).toBe(`compose ran: compose -f ${file} up -d`);
}

async function reqSvc015A2(): Promise<void> {
  const log = fakeDocker();
  expect((await call('docker_compose', { action: 'up' })).text).toMatch(/no compose file/);
  write('compose.yaml', 'services: {}\n');
  expect((await call('docker_compose', { action: 'build' })).text).toMatch(/^Refused: action must be/);
  fs.writeFileSync(path.join(base, 'compose.yaml'), 'x');
  expect((await call('docker_compose', { action: 'up', file: '../compose.yaml' })).text).toMatch(/^Refused/);
  expect(fs.existsSync(log)).toBe(false);
}

// ------------------------------------------------------------------ REQ-SVC-016

async function reqSvc016A1(): Promise<void> {
  const rnd = (n: number): Buffer => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7919 + n) % 251));
  for (let i = 0; i < 12; i++) write(`dist/assets/f${i}.${i % 3 === 0 ? 'css' : 'js'}`, rnd(2000 + i * 1500));
  write('dist/logo.png', rnd(90_000));
  write('dist/hero.jpg', rnd(90_000));
  const out = (await call('bundle_size', { budgetKb: 1 })).json();
  expect(out.largest).toHaveLength(10);
  expect(out.totals.files).toBe(12);
  expect(out.largest.every((f: { path: string }) => /\.(js|css)$/.test(f.path))).toBe(true);
  for (const f of out.largest) expect(f.overBudget).toBe(f.gzip > 1024);
  const gz = out.largest.map((f: { gzip: number }) => f.gzip);
  expect([...gz].sort((a, b) => b - a)).toEqual(gz);
}

async function reqSvc016A2(): Promise<void> {
  const r = await call('bundle_size');
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/no dist or build folder.*build the frontend first/);
}

// ------------------------------------------------------------------ REQ-SVC-017

const solid = (w: number, h: number, rgba: number[]): Image => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  return { width: w, height: h, data };
};

async function reqSvc017A1(): Promise<void> {
  write('shots/a.png', encodePng(solid(100, 100, [10, 20, 30, 255])));
  write('shots/b.png', encodePng(solid(100, 100, [10, 20, 30, 255]), { colourType: 2, filters: Array(100).fill(4) }));
  const r = (await call('visual_diff', { before: 'shots/a.png', after: 'shots/b.png' })).json();
  expect(r).toMatchObject({ passed: true, differingPixels: 0 });
  expect(fs.existsSync(path.join(repo, 'shots/b.diff.png'))).toBe(false);
}

async function reqSvc017A2(): Promise<void> {
  const a = solid(100, 100, [200, 200, 200, 255]);
  const b = { ...a, data: Uint8Array.from(a.data) };
  for (let i = 0; i < 50; i++) b.data[(i * 197) * 4] = 0;
  write('shots/a.png', encodePng(a));
  write('shots/b.png', encodePng(b));
  const r = (await call('visual_diff', { before: 'shots/a.png', after: 'shots/b.png' })).json();
  expect(r).toMatchObject({ passed: false, differingPixels: 50, percent: 0.5, threshold: 0.1 });
  const diff = decodePng(fs.readFileSync(r.diffPath));
  let red = 0;
  for (let i = 0; i < diff.width * diff.height; i++) if (diff.data[i * 4] === 255 && diff.data[i * 4 + 1] === 0 && diff.data[i * 4 + 2] === 0) red++;
  expect(red).toBe(50);
  expect(r.diffPath).toBe(path.join(repo, 'shots', 'b.diff.png'));
}

async function reqSvc017A3(): Promise<void> {
  write('shots/a.png', encodePng(solid(4, 4, [1, 2, 3, 255])));
  write('shots/photo.png', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]));
  const deep = encodePng(solid(4, 4, [1, 2, 3, 255]));
  deep[24] = 16;
  write('shots/deep.png', deep);
  expect((await call('visual_diff', { before: 'shots/a.png', after: 'shots/photo.png' })).text).toMatch(/not a PNG/);
  expect((await call('visual_diff', { before: 'shots/a.png', after: 'shots/deep.png' })).text).toMatch(/16-bit PNGs are not supported/);
  const same = await call('visual_diff', { before: 'shots/a.png', after: 'shots/deep.png', diffPath: 'shots/a.png' });
  expect(same.text).toMatch(/^Refused: diffPath/);
  expect(fs.readdirSync(path.join(repo, 'shots')).sort()).toEqual(['a.png', 'deep.png', 'photo.png']);
}

// ------------------------------------------------------------------ REQ-SVC-018

async function reqSvc018A1(): Promise<void> {
  const r = loadServiceRules(repo);
  expect(r).toMatchObject({ startTimeoutMs: 120_000, memoryMb: 512, bundleBudgetKb: 500, warnings: [] });
  expect(r.http).toEqual({ allowedHosts: [], blockedHosts: [], timeoutMs: 30_000, maxResponseBytes: 256 * 1024 });
}

async function reqSvc018A2(): Promise<void> {
  for (const v of [0, 'long', 99999]) {
    config({ startTimeoutSeconds: v });
    expect(loadServiceRules(repo).startTimeoutMs).toBe(120_000);
    const r = await call('service_status');
    expect(r.text).toMatch(/Configuration warning: specship\.config\.json: services\.startTimeoutSeconds/);
  }
}

async function reqSvc018A3(): Promise<void> {
  config({ http: { allowedHosts: ['*.uat.example.corp'], timeoutSeconds: 3 } });
  const allowed = await call('http_request', { url: 'https://api.uat.example.corp.invalid/x' });
  expect(allowed.text).toMatch(/^Refused/);
  const inList = await call('http_request', { url: 'https://api.uat.example.corp/x' });
  expect(inList.isError).toBe(true);
  expect(inList.text).not.toMatch(/^Refused/);
  expect(inList.text).toMatch(/GET https:\/\/api\.uat\.example\.corp\/x failed/);
}

// ------------------------------------------------------------------ REQ-SVC-019

function allowedTools(toml: string): string[] {
  return toml.split('[[rule]]').slice(1)
    .filter((r) => r.includes('mcpName = "specship"') && r.includes('decision = "allow"'))
    .flatMap((r) => [...(/toolName = \[([^\]]*)\]/.exec(r)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]!));
}

async function reqSvc019A1(): Promise<void> {
  const all = [...YoloServiceReadTools, ...YoloServiceRunTools];
  expect(all).toHaveLength(14);
  const served = new Set(tools.map((t) => t.name));
  for (const t of all) expect(served.has(t), t).toBe(true);
  for (const toml of [renderGeminiPolicyToml(), renderGeminiAdminPolicyToml()]) {
    const allowed = allowedTools(toml);
    for (const t of all) expect(allowed, t).toContain(t);
  }
}

async function reqSvc019A2(): Promise<void> {
  expect(YoloServiceReadTools).toHaveLength(7);
  for (const t of YoloServiceReadTools) expect(ReadOnlySpecShipTools).toContain(t);
  for (const t of YoloServiceRunTools) expect(ReadOnlySpecShipTools).not.toContain(t);
}

describe('yolo service tools: scope and configuration (REQ-SVC-001, 004, 018, 019)', () => {
  it('REQ-SVC-001.A1: without projectPath the project root is used', reqSvc001A1, T);
  it.skipIf(!POSIX)('REQ-SVC-001.A2: paths outside the project are refused', reqSvc001A2, T);
  it('REQ-SVC-004.A1: declared settings override and add services', reqSvc004A1, T);
  it('REQ-SVC-004.A2: the stack starts in dependency order and stops in reverse', reqSvc004A2, T);
  it('REQ-SVC-004.A3: loops and unknown dependencies start nothing', reqSvc004A3, T);
  it('REQ-SVC-004.A4: invalid declared services are left out with a warning', reqSvc004A4, T);
  it('REQ-SVC-018.A1: no services section keeps the defaults', reqSvc018A1, T);
  it('REQ-SVC-018.A2: an invalid limit keeps the default with a warning', reqSvc018A2, T);
  it('REQ-SVC-018.A3: allowedHosts lets a matching host through', reqSvc018A3, T);
  it('REQ-SVC-019.A1: both policies allow all fourteen service tools', reqSvc019A1, T);
  it('REQ-SVC-019.A2: the seven read tools are read-only, the seven others are not', reqSvc019A2, T);
});

describe.skipIf(!POSIX)('yolo service tools: running services (REQ-SVC-005..011)', () => {
  it('REQ-SVC-005.A1: an agent command starts and is ready', reqSvc005A1, T);
  it('REQ-SVC-005.A2: shells, inline code, publishing, outside paths and taken ids are refused', reqSvc005A2, T);
  it('REQ-SVC-006.A1: a port held by another program is refused naming it', reqSvc006A1, T);
  it('REQ-SVC-006.A2: a running service is not started twice', reqSvc006A2, T);
  it('REQ-SVC-006.A3: a reused process id is never stopped', reqSvc006A3, T);
  it('REQ-SVC-007.A1: a service with a health address is ready by HTTP', reqSvc007A1, T);
  it.skipIf(!HAS_PYTHON)('REQ-SVC-007.A2: a service without a health address is ready by TCP', reqSvc007A2, T);
  it('REQ-SVC-007.A3: a crash during start returns the exit code and the log', reqSvc007A3, T);
  it('REQ-SVC-007.A4: a service that never listens is stopped at the start limit', reqSvc007A4, T);
  it('REQ-SVC-007.A5: a silent failure still logs what was run', reqSvc007A5, T);
  it('REQ-SVC-008.A1: stopping ends the service, its children and its port', reqSvc008A1, T);
  it('REQ-SVC-008.A2: the stack stops at the first service that fails', reqSvc008A2, T);
  it('REQ-SVC-008.A3: logs are clamped to 2000 lines; no log is an error', reqSvc008A3, T);
  it('REQ-SVC-009.A1: closing the server input stops its services', reqSvc009A1, T);
  it('REQ-SVC-009.A2: SIGTERM to the server stops its services', reqSvc009A2, T);
  it('REQ-SVC-009.A3: after SIGKILL a new server finds and stops the leftover', reqSvc009A3, T);
  it('REQ-SVC-010.A1: services carry the marker, CI, no browser and a memory bound', reqSvc010A1, T);
  it('REQ-SVC-010.A2: the marker cannot be removed and approval is refused', reqSvc010A2, T);
  it('REQ-SVC-011.A1: arguments never reach a shell', reqSvc011A1, T);
  it('REQ-SVC-011.A3: on Windows mvn is found as mvn.cmd and run by its full path', reqSvc011A3, T);
  it('REQ-SVC-011.A4: a program that is not found is refused before anything starts', reqSvc011A4, T);
});

describe.skipIf(!POSIX)('yolo service tools: calling and inspecting (REQ-SVC-012..017)', () => {
  it('REQ-SVC-012.A1: a GET on a running service returns status and JSON', reqSvc012A1, T);
  it('REQ-SVC-012.A2: outside hosts, metadata and file URLs are refused', reqSvc012A2, T);
  it('REQ-SVC-012.A3: large answers are cut and redirects are not followed', reqSvc012A3, T);
  it('REQ-SVC-012.A4: a graphql input is sent as a JSON POST', reqSvc012A4, T);
  it('REQ-SVC-013.A1: mismatched proxy ports are reported and the file is unchanged', reqSvc013A1, T);
  it('REQ-SVC-013.A2: align rewrites only the mismatched port digits', reqSvc013A2, T);
  it('REQ-SVC-013.A3: a frontend without proxy configuration is an error', reqSvc013A3, T);
  it('REQ-SVC-014.A1: Docker status and logs are read', reqSvc014A1, T);
  it('REQ-SVC-014.A2: bad container names and a missing Docker are errors', reqSvc014A2, T);
  it('REQ-SVC-015.A1: compose up runs detached on the project file', reqSvc015A1, T);
  it('REQ-SVC-015.A2: other actions, outside files and no compose file are refused', reqSvc015A2, T);
  it('REQ-SVC-016.A1: the ten largest scripts and styles by compressed size', reqSvc016A1, T);
  it('REQ-SVC-016.A2: no build output is an error suggesting a build', reqSvc016A2, T);
  it('REQ-SVC-017.A1: identical screenshots pass and write nothing', reqSvc017A1, T);
  it('REQ-SVC-017.A2: differing pixels are counted and drawn in red', reqSvc017A2, T);
  it('REQ-SVC-017.A3: non-PNGs, 16-bit PNGs and a diffPath over an input are refused', reqSvc017A3, T);
});
