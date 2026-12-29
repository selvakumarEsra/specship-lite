/**
 * BUILD-DOC — the yolo build tools end to end: the real ToolHandler, real
 * node and npm, a fake Maven wrapper, fake installed binaries and a local fake
 * npm registry, so nothing reaches the network or the developer's npm config.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import * as zlib from 'zlib';
import * as crypto from 'crypto';
import { execFileSync } from 'child_process';
import { ToolHandler, tools } from '../src/mcp/tools';
import { runProgram } from '../src/exec/run';
import { loadBuildRules } from '../src/build/policy';
import { ReadOnlySpecShipTools, YoloBuildReadTools, YoloBuildRunTools } from '../src/mcp/readonly-tools';
import { renderGeminiPolicyToml, renderGeminiAdminPolicyToml } from '../src/installer/targets/gemini';

const POSIX = process.platform !== 'win32';
const SPECSHIP_BIN = path.resolve(__dirname, '..', 'dist', 'bin', 'specship.js');

let base: string;
let repo: string;
let origCwd: string;
let server: http.Server;
let registry: string;
const origEnv = { ...process.env };

// ------------------------------------------------------------------ fake registry

const VERSIONS = Array.from({ length: 120 }, (_, i) => `1.0.${i}`);

function packument(name: string): Record<string, unknown> | null {
  const v = (version: string, deps?: Record<string, string>) => ({
    name, version, ...(deps ? { dependencies: deps } : {}),
    dist: { tarball: `${registry}${name}/-/${name}-${version}.tgz`, shasum: '0'.repeat(40) },
  });
  if (name === 'semver') return { name, 'dist-tags': { latest: VERSIONS.at(-1) }, versions: Object.fromEntries(VERSIONS.map((x) => [x, v(x)])) };
  if (name === 'a') return { name, 'dist-tags': { latest: '2.0.0' }, versions: { '1.0.0': v('1.0.0', { b: '^1.0.0' }), '2.0.0': v('2.0.0', { b: '^1.0.0' }) } };
  if (name === 'b') return { name, 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': v('1.0.0') } };
  return null;
}

const ADVISORIES = {
  a: [{ id: 2, url: 'https://example.invalid/2', title: 'High in a', severity: 'high', vulnerable_versions: '<2.0.0', cwe: [], cvss: { score: 7.5, vectorString: null } }],
  b: [{ id: 1, url: 'https://example.invalid/1', title: 'Moderate in b', severity: 'moderate', vulnerable_versions: '<=1.0.0', cwe: [], cvss: { score: 5, vectorString: null } }],
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = decodeURIComponent((req.url ?? '/').split('?')[0]!).replace(/^\//, '');
      if (req.method === 'POST' && url.includes('security/advisories/bulk')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(ADVISORIES));
        return;
      }
      if (req.method === 'POST' && url.includes('security/audits')) {
        res.writeHead(404); res.end(); return;
      }
      const p = packument(url);
      if (!p) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}'); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(p));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  registry = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  void zlib; void crypto;
});

afterAll(() => { server.close(); });

// ------------------------------------------------------------------ fixture

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const write = (rel: string, body: string, mode?: number): void => {
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, mode ? { mode } : undefined);
};
const pkg = (scripts: Record<string, string>, extra: Record<string, unknown> = {}): void =>
  write('package.json', JSON.stringify({ name: 'fx', version: '1.0.0', scripts, ...extra }, null, 2));

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-build-')));
  repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 'T');
  git(repo, 'config', 'commit.gpgsign', 'false');
  pkg({ build: 'node print-args.js' });
  write('print-args.js', 'console.log(JSON.stringify(process.argv.slice(2)));\n');
  write('.npmrc', `registry=${registry}\n`);
  fs.writeFileSync(path.join(base, 'user.npmrc'), '');
  fs.writeFileSync(path.join(base, 'global.npmrc'), '');
  process.env.npm_config_userconfig = path.join(base, 'user.npmrc');
  process.env.npm_config_globalconfig = path.join(base, 'global.npmrc');
  process.env.npm_config_cache = path.join(base, 'npm-cache');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'feat: first');
  origCwd = process.cwd();
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(origCwd);
  process.env = { ...origEnv };
  fs.rmSync(base, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const res = await new ToolHandler(null).execute(`specship_yolo_${name}`, args);
  return { text: res.content.map((c) => c.text).join('\n'), isError: res.isError === true };
}

/** A project with installed packages a@1.0.0 (needs b) and b@1.0.0, and a lockfile. */
function installedTree(): void {
  pkg({ build: 'node print-args.js' }, { dependencies: { a: '^1.0.0' } });
  write('node_modules/a/package.json', JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { b: '^1.0.0' } }));
  write('node_modules/b/package.json', JSON.stringify({ name: 'b', version: '1.0.0' }));
  write('package-lock.json', JSON.stringify({
    name: 'fx', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: {
      '': { name: 'fx', version: '1.0.0', dependencies: { a: '^1.0.0' } },
      'node_modules/a': { version: '1.0.0', resolved: `${registry}a/-/a-1.0.0.tgz`, dependencies: { b: '^1.0.0' } },
      'node_modules/b': { version: '1.0.0', resolved: `${registry}b/-/b-1.0.0.tgz` },
    },
  }, null, 2));
}

const fakeBin = (name: string): void => write(`node_modules/.bin/${name}`, `#!/bin/sh\necho "${name} $*"\n`, 0o755);
const fakeMaven = (): void => {
  write('pom.xml', '<project/>\n');
  write('mvnw', '#!/bin/sh\necho "ARGS: $*"\ncase "$*" in *-Dfail=true*) echo "[ERROR] Tests run: 1, Failures: 1"; echo "[ERROR] BUILD FAILURE"; exit 1;; esac\necho "[INFO] BUILD SUCCESS"\n', 0o755);
};

const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

// ------------------------------------------------------------------ REQ-BUILD-001

async function reqBuild001A1(): Promise<void> {
  const r = await call('npm_scripts');
  expect(r.isError).toBe(false);
  const out = JSON.parse(r.text);
  expect(out.folder).toBe(repo);
  expect(out.scripts.map((s: { name: string }) => s.name)).toEqual(['build']);
}

async function reqBuild001A2(): Promise<void> {
  write('web/package.json', JSON.stringify({ name: 'web', scripts: { lint: 'echo lint' } }));
  const sub = JSON.parse((await call('npm_scripts', { projectPath: 'web' })).text);
  expect(sub.name).toBe('web');
  const wt = path.join(base, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature/wt', wt);
  const viaWt = await call('npm_scripts', { projectPath: wt });
  expect(viaWt.isError).toBe(false);
  expect(JSON.parse(viaWt.text).folder).toBe(wt);
}

async function reqBuild001A3(): Promise<void> {
  const other = path.join(base, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'package.json'), '{"scripts":{"build":"echo pwned"}}');
  const outside = await call('npm_run', { script: 'build', projectPath: other });
  expect(outside.isError).toBe(true);
  expect(outside.text).toContain(other);
  fs.symlinkSync(other, path.join(repo, 'link'));
  const viaLink = await call('npm_run', { script: 'build', projectPath: 'link' });
  expect(viaLink.isError).toBe(true);
  expect(viaLink.text).toContain(other);
  const up = await call('npm_scripts', { projectPath: '../other' });
  expect(up.isError).toBe(true);
  expect(up.text).not.toContain('pwned');
}

async function reqBuild001A4(): Promise<void> {
  fs.mkdirSync(path.join(repo, 'empty'));
  const npm = await call('npm_run', { script: 'build', projectPath: 'empty' });
  expect(npm.isError).toBe(true);
  expect(npm.text).toMatch(/no package\.json/);
  const mvn = await call('mvn_run', { goals: ['test'], projectPath: 'empty' });
  expect(mvn.isError).toBe(true);
  expect(mvn.text).toMatch(/no pom\.xml/);
}

// ------------------------------------------------------------------ REQ-BUILD-002

async function reqBuild002A1(): Promise<void> {
  const r = await call('node_run', { args: ['print-args.js', 'a.js; echo injected'] });
  expect(r.isError).toBe(false);
  expect(JSON.parse(r.text.split('\n')[0]!)).toEqual(['a.js; echo injected']);
  expect(r.text.split('\n')).not.toContain('injected');
}

async function reqBuild002A2(): Promise<void> {
  const pids = path.join(base, 'pids');
  write('spawner.js', [
    "const { spawn } = require('child_process');",
    "const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' });",
    `require('fs').writeFileSync(${JSON.stringify(pids)}, c.pid + ' ' + process.pid);`,
    'setTimeout(() => {}, 60000);',
  ].join('\n'));
  const started = Date.now();
  const r = await runProgram(process.execPath, ['spawner.js'], { cwd: repo, timeoutMs: 1500, keep: 'tail', mergeStderr: true });
  expect(r.timedOut).toBe(true);
  expect(Date.now() - started).toBeLessThan(1500 + 5000);
  const [child, parent] = fs.readFileSync(pids, 'utf8').split(' ').map(Number) as [number, number];
  for (let i = 0; i < 20 && (pidAlive(child) || pidAlive(parent)); i++) await new Promise((res) => setTimeout(res, 100));
  expect(pidAlive(parent)).toBe(false);
  expect(pidAlive(child)).toBe(false);
}

async function reqBuild002A3(): Promise<void> {
  write('big.js', "const line = 'x'.repeat(99) + '\\n'; for (let i = 0; i < 30000; i++) process.stdout.write(line); console.log('THE-END');\n");
  const r = await call('node_run', { args: ['big.js'] });
  expect(r.isError).toBe(false);
  expect(r.text.startsWith('[output cut: showing the last 1 MB]')).toBe(true);
  expect(r.text.trimEnd().endsWith('THE-END')).toBe(true);
  expect(Buffer.byteLength(r.text)).toBeLessThan(1024 * 1024 + 200);
}

async function reqBuild002A5(): Promise<void> {
  write('env.js', [
    "let tty = 'none';",
    "try { require('fs').openSync('/dev/tty', 'r'); tty = 'opened'; } catch (e) { tty = e.code; }",
    'console.log(JSON.stringify({ ci: process.env.CI, tty, stdinTTY: !!process.stdin.isTTY }));',
  ].join('\n'));
  const r = JSON.parse((await call('node_run', { args: ['env.js'] })).text);
  expect(r.ci).toBe('true');
  expect(r.stdinTTY).toBe(false);
  expect(r.tty).not.toBe('opened');
}

// ------------------------------------------------------------------ REQ-BUILD-003

async function reqBuild003A1(): Promise<void> {
  pkg({ fail: 'node -e "console.log(\'about to fail\'); process.exit(2)"' });
  const r = await call('npm_run', { script: 'fail' });
  expect(r.isError).toBe(true);
  expect(r.text.split('\n')[0]).toBe('npm run fail failed with exit code 2');
  expect(r.text).toContain('about to fail');
}

async function reqBuild003A2(): Promise<void> {
  fakeMaven();
  const r = await call('mvn_run', { goals: ['test', '-Dfail=true'] });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/failed with exit code 1/);
  expect(r.text).toContain('BUILD FAILURE');
}

async function reqBuild003A3(): Promise<void> {
  installedTree();
  const outdated = await call('npm_outdated');
  expect(outdated.isError, outdated.text).toBe(false);
  expect(JSON.parse(outdated.text).a.latest).toBe('2.0.0');
  const audit = await call('npm_audit');
  expect(audit.isError, audit.text).toBe(false);
  expect(Object.keys(JSON.parse(audit.text).vulnerabilities).sort()).toEqual(['a', 'b']);
}

async function reqBuild003A4(): Promise<void> {
  fs.writeFileSync(path.join(repo, 'specship.config.json'), JSON.stringify({ build: { runSeconds: 5 } }));
  write('sleep.js', 'setTimeout(() => {}, 8000);\n');
  const started = Date.now();
  const r = await call('node_run', { args: ['sleep.js'] });
  expect(Date.now() - started).toBeLessThan(7500);
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/stopped after 5 s/);
}

// ------------------------------------------------------------------ REQ-BUILD-004

async function reqBuild004A1(): Promise<void> {
  write('scripts/build.mjs', 'console.log("built", process.argv.slice(2).join(","));\n');
  const r = await call('node_run', { args: ['scripts/build.mjs', '--fast'] });
  expect(r.text).toContain('built --fast');
  write('src/a.js', 'const x = 1;\n');
  expect((await call('node_run', { args: ['--check', 'src/a.js'] })).isError).toBe(false);
  write('src/bad.js', 'const = ;\n');
  expect((await call('node_run', { args: ['--check', 'src/bad.js'] })).isError).toBe(true);
}

async function reqBuild004A3(): Promise<void> {
  fs.writeFileSync(path.join(base, 'outside.js'), 'console.log("ran outside")');
  for (const script of ['../outside.js', path.join(base, 'outside.js'), 'missing.js']) {
    const r = await call('node_run', { args: [script] });
    expect(r.isError, script).toBe(true);
    expect(r.text).not.toContain('ran outside');
  }
}

// ------------------------------------------------------------------ REQ-BUILD-005

async function reqBuild005A1(): Promise<void> {
  for (const b of ['tsc', 'prettier', 'eslint']) fakeBin(b);
  expect((await call('npx_run', { args: ['tsc', '--noEmit'] })).text).toContain('tsc --noEmit');
  expect((await call('npx_run', { args: ['prettier', '--check', 'src/'] })).text).toContain('prettier --check src/');
  expect((await call('npx_run', { args: ['eslint', 'src/'] })).text).toContain('eslint src/');
}

async function reqBuild005A2(): Promise<void> {
  const r = await call('npx_run', { args: ['cowsay', 'hi'] });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/not installed/);
}

async function reqBuild005A3(): Promise<void> {
  for (const b of ['tsc', 'vite', 'nodemon']) fakeBin(b);
  for (const args of [['-c', 'rm -rf .'], ['--package', 'x', 'x'], ['tsc', '--watch'], ['vite'], ['nodemon', 'a.js']]) {
    const r = await call('npx_run', { args });
    expect(r.isError, args.join(' ')).toBe(true);
    expect(r.text).toMatch(/^Refused/);
  }
}

// ------------------------------------------------------------------ REQ-BUILD-006

async function reqBuild006A1(): Promise<void> {
  const r = await call('npm_run', { script: 'build', args: ['--mode', 'prod'] });
  expect(r.isError, r.text).toBe(false);
  expect(r.text).toContain('["--mode","prod"]');
}

async function reqBuild006A2(): Promise<void> {
  const r = await call('npm_run', { script: 'nope' });
  expect(r.isError).toBe(true);
  expect(r.text).toContain('defined: build');
}

async function reqBuild006A3(): Promise<void> {
  pkg({ build: 'node print-args.js', start: 'node print-args.js', 'dev:api': 'node print-args.js', 'watch.css': 'node print-args.js' });
  for (const script of ['start', 'dev:api', 'watch.css']) expect((await call('npm_run', { script })).isError, script).toBe(true);
  expect((await call('npm_run', { script: 'build', args: ['--watch'] })).isError).toBe(true);
}

// ------------------------------------------------------------------ REQ-BUILD-007

function testProject(testScript?: string): void {
  pkg(testScript ? { test: testScript } : { build: 'echo b' });
  write('run-tests.js', [
    "const fs = require('fs');",
    'const pattern = process.argv[2];',
    "const files = fs.readdirSync('tests').filter((f) => !pattern || f.includes(pattern));",
    "for (const f of files) console.log('ran: ' + f);",
  ].join('\n'));
  write('tests/auth.test.js', '');
  write('tests/cart.test.js', '');
}

async function reqBuild007A1(): Promise<void> {
  testProject('node run-tests.js');
  const r = await call('npm_test', { testPattern: 'auth' });
  expect(r.isError, r.text).toBe(false);
  expect(r.text).toContain('ran: auth.test.js');
  expect(r.text).not.toContain('ran: cart.test.js');
}

async function reqBuild007A2(): Promise<void> {
  testProject();
  const r = await call('npm_test');
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/no "test" script/);
}

async function reqBuild007A3(): Promise<void> {
  testProject('node run-tests.js');
  expect((await call('npm_test', { args: ['--watch'] })).isError).toBe(true);
}

// ------------------------------------------------------------------ REQ-BUILD-008

async function reqBuild008A1(): Promise<void> {
  pkg({ build: 'tsc', dev: 'vite' }, { packageManager: 'npm@11.0.0', engines: { node: '>=20' } });
  const out = JSON.parse((await call('npm_scripts')).text);
  expect(out.packageManager).toBe('npm@11.0.0');
  const byName = Object.fromEntries(out.scripts.map((s: { name: string }) => [s.name, s]));
  expect(byName.build).toMatchObject({ command: 'tsc', refusedByNpmRun: false });
  expect(byName.dev).toMatchObject({ command: 'vite', refusedByNpmRun: true });
}

async function reqBuild008A2(): Promise<void> {
  write('package.json', '{ not json');
  const r = await call('npm_scripts');
  expect(r.isError).toBe(true);
  expect(r.text).toContain(path.join(repo, 'package.json'));
}

// ------------------------------------------------------------------ REQ-BUILD-009

async function reqBuild009A1(): Promise<void> {
  fakeMaven();
  const r = await call('mvn_run', { goals: ['clean', 'test'] });
  expect(r.isError, r.text).toBe(false);
  expect(r.text).toContain('ARGS: -B clean test');
}

async function reqBuild009A2(): Promise<void> {
  fakeMaven();
  for (const goals of [['deploy'], ['release:prepare'], ['spring-boot:run'], ['clean', 'install', '-f', '/elsewhere/pom.xml']]) {
    const r = await call('mvn_run', { goals });
    expect(r.isError, goals.join(' ')).toBe(true);
    expect(r.text).not.toContain('ARGS:');
  }
}

async function reqBuild009A3(): Promise<void> {
  fakeMaven();
  expect((await call('mvn_run', { goals: ['-B', 'verify'] })).text).toContain('ARGS: -B verify\n');
}

async function reqBuild009A4(): Promise<void> {
  fakeMaven();
  for (const goals of [['dependency:purge-local-repository'], ['archetype:generate'], ['help:evaluate', '-Dexpression=project.version'], ['test', '-DinteractiveMode=true']]) {
    expect((await call('mvn_run', { goals })).isError, goals.join(' ')).toBe(true);
  }
  const ok = await call('mvn_run', { goals: ['help:evaluate', '-Dexpression=project.version', '-q', '-DforceStdout'] });
  expect(ok.isError).toBe(false);
}

// ------------------------------------------------------------------ REQ-BUILD-010

async function reqBuild010A1(): Promise<void> {
  const r = await call('npm_view', { packageName: 'semver', field: 'versions' });
  expect(r.isError, r.text).toBe(false);
  const v = JSON.parse(r.text);
  expect(v).toHaveLength(15);
  expect(v.at(-1)).toBe('1.0.119');
}

async function reqBuild010A2(): Promise<void> {
  expect(JSON.parse((await call('npm_view', { packageName: 'semver', field: 'versions', limit: 500 })).text)).toHaveLength(100);
  expect(JSON.parse((await call('npm_view', { packageName: 'semver', field: 'versions', limit: 0 })).text)).toHaveLength(15);
  expect(JSON.parse((await call('npm_view', { packageName: 'semver', field: 'versions', limit: 'x' })).text)).toHaveLength(15);
}

async function reqBuild010A3(): Promise<void> {
  for (const name of ['--registry=http://evil', 'a b', '../x']) {
    const r = await call('npm_view', { packageName: name });
    expect(r.isError, name).toBe(true);
    expect(r.text).toMatch(/^Refused/);
  }
}

// ------------------------------------------------------------------ REQ-BUILD-011

async function reqBuild011A1(): Promise<void> {
  const r = await call('npm_config_get', { key: 'registry' });
  expect(r.isError, r.text).toBe(false);
  expect(JSON.parse(r.text).value).toBe(registry);
}

async function reqBuild011A2(): Promise<void> {
  for (const key of ['_authToken', '//registry.example.com/:_authToken', '_auth', 'password', 'email']) {
    const r = await call('npm_config_get', { key });
    expect(r.isError, key).toBe(true);
    expect(r.text).toMatch(/^Refused/);
  }
}

async function reqBuild011A3(): Promise<void> {
  write('.npmrc', `registry=${registry}\nproxy=http://user:secret@proxy:8080/\n`);
  const r = await call('npm_config_get', { key: 'proxy' });
  expect(r.isError, r.text).toBe(false);
  const out = JSON.parse(r.text);
  // Older npm returns the URL (redacted here); npm 11 declines to show it.
  if (out.protected) expect(out.value).toBeNull();
  else expect(out.value).toBe('http://proxy:8080/');
  expect(r.text).not.toContain('secret');
}

// ------------------------------------------------------------------ REQ-BUILD-012

const fingerprint = (): string => {
  const h = crypto.createHash('sha256');
  for (const f of ['package.json', 'package-lock.json']) h.update(fs.readFileSync(path.join(repo, f)));
  h.update(fs.readdirSync(path.join(repo, 'node_modules')).join(','));
  return h.digest('hex');
};

async function reqBuild012A1(): Promise<void> {
  installedTree();
  const before = fingerprint();
  await call('npm_explain', { packageName: 'b' });
  await call('npm_ls', { depth: 3 });
  await call('npm_outdated');
  await call('npm_audit');
  expect(fingerprint()).toBe(before);
}

async function reqBuild012A2(): Promise<void> {
  installedTree();
  const r = await call('npm_explain', { packageName: 'b' });
  expect(r.isError, r.text).toBe(false);
  expect(r.text).toContain('"a"');
}

async function reqBuild012A3(): Promise<void> {
  installedTree();
  const top = JSON.parse((await call('npm_ls')).text);
  expect(Object.keys(top.dependencies)).toEqual(['a']);
  expect(top.dependencies.a.dependencies).toBeUndefined();
  const deep = JSON.parse((await call('npm_ls', { depth: 9 })).text);
  expect(deep.dependencies.a.dependencies.b.version).toBe('1.0.0');
}

async function reqBuild012A4(): Promise<void> {
  installedTree();
  const r = await call('npm_audit', { level: 'high' });
  expect(r.isError, r.text).toBe(false);
  expect(Object.keys(JSON.parse(r.text).vulnerabilities)).toEqual(['a']);
}

async function reqBuild012A5(): Promise<void> {
  installedTree();
  for (const [tool, args] of [['npm_explain', { packageName: '--global' }], ['npm_ls', { packageName: 'a b' }], ['npm_audit', { level: 'severe' }]] as const) {
    const r = await call(tool, args);
    expect(r.isError, tool).toBe(true);
    expect(r.text).toMatch(/^Refused/);
  }
}

// ------------------------------------------------------------------ REQ-BUILD-013

async function reqBuild013A1(): Promise<void> {
  pkg({ approve: `node ${JSON.stringify(SPECSHIP_BIN)} approve` });
  const r = await call('npm_run', { script: 'approve' });
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/refused: it is running inside a coding agent's shell/);
  expect(fs.existsSync(path.join(repo, '.specship'))).toBe(false);
}

async function reqBuild013A2(): Promise<void> {
  write('env.js', 'console.log(JSON.stringify({ marker: process.env.SPECSHIP_AGENT_TOOL, ci: process.env.CI }));\n');
  expect(JSON.parse((await call('node_run', { args: ['env.js'] })).text)).toEqual({ marker: '1', ci: 'true' });
}

// ------------------------------------------------------------------ REQ-BUILD-014

async function reqBuild014A1(): Promise<void> {
  write('sleep.js', `setTimeout(() => console.log('done'), ${6000});\n`);
  fs.writeFileSync(path.join(repo, 'specship.config.json'), JSON.stringify({ build: { runSeconds: 10 } }));
  const finishedRun = await call('node_run', { args: ['sleep.js'] });
  expect(finishedRun.isError).toBe(false);
  expect(finishedRun.text).toContain('done');
  fs.writeFileSync(path.join(repo, 'specship.config.json'), JSON.stringify({ build: { runSeconds: 5 } }));
  const stopped = await call('node_run', { args: ['sleep.js'] });
  expect(stopped.isError).toBe(true);
  expect(stopped.text).toMatch(/after 5 s/);
}

async function reqBuild014A2(): Promise<void> {
  expect(loadBuildRules(repo)).toEqual({ runMs: 180_000, mavenMs: 300_000, registryMs: 30_000, localMs: 15_000 });
}

async function reqBuild014A3(): Promise<void> {
  for (const v of [0, 'fast', 99999]) {
    fs.writeFileSync(path.join(repo, 'specship.config.json'), JSON.stringify({ build: { runSeconds: v, mavenSeconds: 60 } }));
    const rules = loadBuildRules(repo);
    expect(rules.runMs).toBe(180_000);
    expect(rules.mavenMs).toBe(60_000);
    expect(rules.warning).toMatch(/specship\.config\.json/);
    const r = await call('npm_scripts');
    expect(r.text).toContain(`Configuration warning: ${rules.warning}`);
  }
}

// ------------------------------------------------------------------ REQ-BUILD-015

const ALL_BUILD = [...YoloBuildReadTools, ...YoloBuildRunTools];

function allowedTools(toml: string): string[] {
  return toml.split('[[rule]]').slice(1)
    .filter((r) => r.includes('mcpName = "specship"') && r.includes('decision = "allow"'))
    .flatMap((r) => [...(/toolName = \[([^\]]*)\]/.exec(r)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]!));
}

async function reqBuild015A1(): Promise<void> {
  expect(ALL_BUILD).toHaveLength(17); // + mvn_test, gradle_test (REQ-BUILD-017/018)
  const served = new Set(tools.map((t) => t.name));
  for (const t of ALL_BUILD) expect(served.has(t), t).toBe(true);
  for (const toml of [renderGeminiPolicyToml(), renderGeminiAdminPolicyToml()]) {
    const allowed = allowedTools(toml);
    for (const t of ALL_BUILD) expect(allowed, t).toContain(t);
  }
}

async function reqBuild015A2(): Promise<void> {
  expect(YoloBuildReadTools).toHaveLength(8);
  for (const t of YoloBuildReadTools) expect(ReadOnlySpecShipTools).toContain(t);
  for (const t of YoloBuildRunTools) expect(ReadOnlySpecShipTools).not.toContain(t);
}

// ------------------------------------------------------------------ REQ-BUILD-016

async function reqBuild016A1(): Promise<void> {
  fakeBin('tsc'); fakeBin('vite');
  pkg({ build: 'tsc && vite build' });
  const r = await call('npm_run', { script: 'build' });
  expect(r.isError, r.text).toBe(false);
  expect(r.text).toContain('vite build');
}

async function reqBuild016A2(): Promise<void> {
  pkg({ api: 'nodemon src/server.js', ui: 'vite', release: 'npm run build && npm publish', compile: 'tsc --watch', build: 'tsc' });
  for (const [script, cmd] of [['api', 'nodemon src/server.js'], ['ui', 'vite'], ['release', 'npm publish'], ['compile', 'tsc --watch']]) {
    const r = await call('npm_run', { script });
    expect(r.isError, script).toBe(true);
    expect(r.text).toContain(`script "${script}"`);
    expect(r.text).toContain(cmd);
  }
}

async function reqBuild016A3(): Promise<void> {
  pkg({ ci: 'npm run release', release: 'npm publish', build: 'tsc', postbuild: 'npm publish' });
  expect((await call('npm_run', { script: 'ci' })).text).toContain('script "release"');
  expect((await call('npm_run', { script: 'build' })).text).toContain('script "postbuild"');
}

async function reqBuild016A4(): Promise<void> {
  testProject('jest --watch');
  const marker = path.join(base, 'ran');
  write('node_modules/.bin/jest', `#!/bin/sh\ntouch ${JSON.stringify(marker)}\n`, 0o755);
  const r = await call('npm_test');
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(/passes --watch/);
  expect(fs.existsSync(marker)).toBe(false);
}

async function reqBuild016A5(): Promise<void> {
  pkg({ a: 'npm run b', b: 'npm run a && npm publish' });
  const r = await call('npm_run', { script: 'a' });
  expect(r.isError).toBe(true);
  expect(r.text).toContain('npm publish');
}

const T = 60_000;

describe('yolo build tools: scope (REQ-BUILD-001)', () => {
  it('REQ-BUILD-001.A1: no projectPath acts on the project root', reqBuild001A1, T);
  it('REQ-BUILD-001.A2: a subfolder and a worktree are accepted', reqBuild001A2, T);
  it('REQ-BUILD-001.A3: outside folders, symlinks out and ../ are refused', reqBuild001A3, T);
  it('REQ-BUILD-001.A4: a missing package.json or pom.xml is named', reqBuild001A4, T);
});

describe('yolo build tools: running programs (REQ-BUILD-002, REQ-BUILD-003)', () => {
  it('REQ-BUILD-002.A1: arguments never reach a shell', reqBuild002A1, T);
  it.skipIf(!POSIX)('REQ-BUILD-002.A2: the time limit stops the program and its children', reqBuild002A2, T);
  it('REQ-BUILD-002.A3: output past 1 MB keeps the end with a note', reqBuild002A3, T);
  it.skipIf(!POSIX)('REQ-BUILD-002.A5: programs see CI=true and have no terminal', reqBuild002A5, T);
  it('REQ-BUILD-003.A1: a failing npm script is an error with its exit code', reqBuild003A1, T);
  it.skipIf(!POSIX)('REQ-BUILD-003.A2: a failing Maven build is an error with its summary', reqBuild003A2, T);
  it('REQ-BUILD-003.A3: outdated and audit findings are results, not errors', reqBuild003A3, T);
  it('REQ-BUILD-003.A4: a time limit is an error naming the limit', reqBuild003A4, T);
});

describe('yolo build tools: what may run (REQ-BUILD-004..009, REQ-BUILD-016)', () => {
  it('REQ-BUILD-004.A1: a script file runs with its arguments; --check checks syntax', reqBuild004A1, T);
  it('REQ-BUILD-004.A3: a script outside the folder or missing is refused', reqBuild004A3, T);
  it.skipIf(!POSIX)('REQ-BUILD-005.A1: installed binaries run through npx', reqBuild005A1, T);
  it('REQ-BUILD-005.A2: a binary that is not installed is refused', reqBuild005A2, T);
  it.skipIf(!POSIX)('REQ-BUILD-005.A3: shell commands, downloads, watchers and servers are refused', reqBuild005A3, T);
  it('REQ-BUILD-006.A1: a defined script runs with arguments after --', reqBuild006A1, T);
  it('REQ-BUILD-006.A2: an undefined script is refused with the defined list', reqBuild006A2, T);
  it('REQ-BUILD-006.A3: server and watcher scripts are refused by name', reqBuild006A3, T);
  it('REQ-BUILD-007.A1: the test script runs once for the pattern', reqBuild007A1, T);
  it('REQ-BUILD-007.A2: no test script is an error', reqBuild007A2, T);
  it('REQ-BUILD-007.A3: --watch is refused', reqBuild007A3, T);
  it('REQ-BUILD-008.A1: scripts are listed with commands and refusals', reqBuild008A1, T);
  it('REQ-BUILD-008.A2: an invalid package.json is named', reqBuild008A2, T);
  it.skipIf(!POSIX)('REQ-BUILD-009.A1: Maven runs in batch mode through the wrapper', reqBuild009A1, T);
  it.skipIf(!POSIX)('REQ-BUILD-009.A2: publishing, servers and outside POMs are refused', reqBuild009A2, T);
  it.skipIf(!POSIX)('REQ-BUILD-009.A3: -B is not doubled', reqBuild009A3, T);
  it.skipIf(!POSIX)('REQ-BUILD-009.A4: purges and interactive goals are refused', reqBuild009A4, T);
  it.skipIf(!POSIX)('REQ-BUILD-016.A1: a finite build script runs', reqBuild016A1, T);
  it('REQ-BUILD-016.A2: scripts that serve, watch or publish are refused by command', reqBuild016A2, T);
  it('REQ-BUILD-016.A3: called and post scripts are checked too', reqBuild016A3, T);
  it.skipIf(!POSIX)('REQ-BUILD-016.A4: a watching test script is refused and nothing runs', reqBuild016A4, T);
  it('REQ-BUILD-016.A5: a call loop is judged without hanging', reqBuild016A5, T);
});

describe('yolo build tools: npm queries (REQ-BUILD-010..012)', () => {
  it('REQ-BUILD-010.A1: versions are cut to the latest 15', reqBuild010A1, T);
  it('REQ-BUILD-010.A2: the version limit is clamped', reqBuild010A2, T);
  it('REQ-BUILD-010.A3: invalid package names are refused', reqBuild010A3, T);
  it('REQ-BUILD-011.A1: the folder registry is returned', reqBuild011A1, T);
  it('REQ-BUILD-011.A2: credential keys are refused', reqBuild011A2, T);
  it('REQ-BUILD-011.A3: proxy credentials are removed', reqBuild011A3, T);
  it('REQ-BUILD-012.A1: the queries leave the project unchanged', reqBuild012A1, T);
  it('REQ-BUILD-012.A2: explain names the dependent', reqBuild012A2, T);
  it('REQ-BUILD-012.A3: ls is direct-only by default, depth capped at 3', reqBuild012A3, T);
  it('REQ-BUILD-012.A4: audit keeps findings at or above the level', reqBuild012A4, T);
  it('REQ-BUILD-012.A5: invalid names and levels are refused', reqBuild012A5, T);
});

describe('yolo build tools: guards and policy (REQ-BUILD-013..015)', () => {
  it('REQ-BUILD-013.A1: a script cannot record an approval', reqBuild013A1, T);
  it('REQ-BUILD-013.A2: programs carry the agent-tool marker and CI=true', reqBuild013A2, T);
  it('REQ-BUILD-014.A1: build.runSeconds sets the run limit', reqBuild014A1, T);
  it('REQ-BUILD-014.A2: no build section keeps the defaults', reqBuild014A2, T);
  it('REQ-BUILD-014.A3: invalid limits keep the default with a warning', reqBuild014A3, T);
  it('REQ-BUILD-015.A1: both policies allow all seventeen build tools', reqBuild015A1, T);
  it('REQ-BUILD-015.A2: the eight read tools are read-only, the seven run tools are not', reqBuild015A2, T);
});
