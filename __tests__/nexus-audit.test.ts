/**
 * BASE-DOC REQ-BASE-001..005 — the Phase 0 Nexus audit, against a local stub
 * Nexus (no real registry is ever called).
 */
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildInventory, InventoryError, loadToolingList, readLockfilePackages, type AuditItem } from '../src/nexus/inventory';
import { resolveNexusSettings, type NexusSettings } from '../src/nexus/config';
import { auditHasGaps, runNexusAudit, renderNexusAuditMarkdown } from '../src/nexus/audit';
import { decideRead } from '../src/guard/guardrails';
import { credentialFilePaths } from '../src/connectors/config';
import { deadEndpoint, json, runCli, startStub, type CapturedRequest, type Stub } from './helpers/telemetry-fixtures';

const ROOT = path.resolve(__dirname, '..');
const TOKEN = 'nexus-SECRET-token-4242';

let tmp: string;
let stub: Stub | null = null;
const NEXUS_ENV = ['SPECSHIP_NEXUS_CONFIG', 'SPECSHIP_NEXUS_BASE_URL', 'SPECSHIP_NEXUS_USER', 'SPECSHIP_NEXUS_TOKEN', 'SPECSHIP_NEXUS_NPM', 'SPECSHIP_NEXUS_MAVEN', 'SPECSHIP_NEXUS_PYPI', 'SPECSHIP_NEXUS_GO', 'SPECSHIP_NEXUS_CA_CERT', 'SPECSHIP_NEXUS_INSECURE_TLS', 'SPECSHIP_NEXUS_TIMEOUT_MS'];
const saved = new Map<string, string | undefined>();

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-audit-')));
  for (const k of NEXUS_ENV) {
    saved.set(k, process.env[k]);
    delete process.env[k];
  }
  process.env.SPECSHIP_NEXUS_CONFIG = path.join(tmp, 'home', '.specship', 'nexus.json');
});
afterEach(async () => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (stub) await stub.close();
  stub = null;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function cliEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of NEXUS_ENV) delete env[k];
  return { ...env, SPECSHIP_NEXUS_CONFIG: path.join(tmp, 'home', '.specship', 'nexus.json'), ...extra };
}

function settings(base: string, repos: NexusSettings['repositories'], extra: Partial<NexusSettings> = {}): NexusSettings {
  return { baseUrl: base, repositories: repos, insecureTls: false, timeoutMs: 2000, ...extra };
}

function item(ecosystem: AuditItem['ecosystem'], name: string, version: string): AuditItem {
  return { ecosystem, name, version, source: 'tooling' };
}

/** A stub Nexus with an npm, Maven, PyPI and Go repository. */
function nexusHandler(req: CapturedRequest, res: http.ServerResponse): void {
  const url = decodeURIComponent(req.url).replace(/^\/repository\/[^/]+/, '');
  const raw = req.url;
  if (raw.startsWith('/repository/npm/')) {
    if (raw === '/repository/npm/left-pad') return json(res, 200, { name: 'left-pad', 'dist-tags': { latest: '1.3.0' }, versions: { '1.2.0': {}, '1.3.0': {} } });
    if (raw === '/repository/npm/@acme%2fwidget') return json(res, 404, { error: 'not found' });
    if (raw === '/repository/npm/locked') return json(res, 401, {});
    if (raw === '/repository/npm/flaky') return json(res, 503, { message: 'upstream down' });
    const name = raw.slice('/repository/npm/'.length);
    return json(res, 200, { name, versions: Object.fromEntries(['1.0.0', '2.0.0', '0.25.10', '14.0.3', '2.5.0', '7.0.5', '4.0.4'].map((v) => [v, {}])) });
  }
  if (raw.startsWith('/repository/maven/')) {
    if (url === '/org/junit/jupiter/junit-jupiter/5.11.4/junit-jupiter-5.11.4.pom') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      return void res.end('<project/>');
    }
    return json(res, 404, {});
  }
  if (raw.startsWith('/repository/pypi/simple/typing-extensions/')) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return void res.end('<html><body><a href="../../packages/typing_extensions-4.12.2-py3-none-any.whl#sha256=ab">typing_extensions-4.12.2-py3-none-any.whl</a>\n<a href="x">typing_extensions-4.11.0.tar.gz</a></body></html>');
  }
  if (raw === '/repository/go/github.com/!burnt!sushi/toml/@v/v1.4.0.info') return json(res, 200, { Version: 'v1.4.0' });
  return json(res, 404, {});
}

const REPOS = { npm: 'repository/npm', maven: 'repository/maven', pypi: 'repository/pypi', go: 'repository/go' } as const;

// ---------------------------------------------------------------------------

function reqBase001A1(): void {
  const tools = loadToolingList(path.join(ROOT, 'nexus-tooling.json'));
  const byLang = (lang: string): string[] => tools.filter((t) => t.language === lang).map((t) => t.name);
  expect(byLang('java')).toEqual(expect.arrayContaining([
    'org.junit.jupiter:junit-jupiter',
    'org.apache.maven.plugins:maven-surefire-plugin',
    'net.jqwik:jqwik',
    'org.jacoco:jacoco-maven-plugin',
    'org.pitest:pitest-maven',
    'org.apache.maven.plugins:maven-checkstyle-plugin',
    'com.github.spotbugs:spotbugs-maven-plugin',
    'org.apache.maven.plugins:maven-compiler-plugin',
  ]));
  expect(byLang('typescript')).toEqual(expect.arrayContaining(['vitest', 'fast-check', '@vitest/coverage-v8', '@stryker-mutator/core', 'eslint']));
  expect(byLang('python')).toEqual(expect.arrayContaining(['pytest', 'hypothesis', 'coverage', 'mutmut', 'ruff', 'mypy']));
  expect(byLang('go')).toEqual(expect.arrayContaining(['pgregory.net/rapid', 'github.com/go-gremlins/gremlins', 'honnef.co/go/tools']));
  for (const t of tools) {
    expect(['maven', 'npm', 'pypi', 'go']).toContain(t.ecosystem);
    expect(t.version).toMatch(/^v?\d+(\.\d+)+$/);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  expect(pkg.files).toContain('nexus-tooling.json');
}

function reqBase001A2(): void {
  const write = (tools: unknown[]): string => {
    const f = path.join(tmp, `tools-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(f, JSON.stringify({ tools }));
    return f;
  };
  expect(() => loadToolingList(write([{ ecosystem: 'cargo', name: 'proptest', version: '1.5.0' }]))).toThrow(/entry 1 \(proptest\).*unknown ecosystem "cargo"/);
  expect(() => loadToolingList(write([{ ecosystem: 'npm', name: 'vitest' }]))).toThrow(/entry 1 \(vitest\): missing version/);
  expect(() => loadToolingList(write([{ ecosystem: 'npm', name: 'a', version: '1.0.0' }, { ecosystem: 'npm', name: 'eslint', version: '^9.0.0' }]))).toThrow(/entry 2 \(eslint\).*not an exact version/);
  expect(() => loadToolingList(write([{ ecosystem: 'pypi', name: 'ruff', version: 'latest' }]))).toThrow(InventoryError);
}

function lockV3(): string {
  const f = path.join(tmp, 'package-lock.json');
  fs.writeFileSync(f, JSON.stringify({
    name: 'app',
    lockfileVersion: 3,
    packages: {
      '': { name: 'app', version: '1.0.0' },
      'node_modules/commander': { version: '14.0.3' },
      'node_modules/vitest': { version: '2.1.9', dev: true },
      'node_modules/@types/node': { version: '24.0.1', dev: true },
      'node_modules/a': { version: '1.0.0' },
      'node_modules/a/node_modules/b': { version: '2.0.0' },
      'node_modules/b': { version: '1.0.0', dev: true },
      'node_modules/@esbuild/darwin-arm64': { version: '0.21.5', dev: true, optional: true },
      'node_modules/my-workspace': { resolved: 'packages/ws', link: true },
      'packages/ws': { name: 'ws', version: '0.0.1' },
      'node_modules/dup/node_modules/commander': { version: '14.0.3', dev: true },
    },
  }));
  return f;
}

function reqBase002A1(): void {
  const items = readLockfilePackages(lockV3());
  expect(items.map((i) => `${i.name}@${i.version}`)).toEqual([
    '@esbuild/darwin-arm64@0.21.5',
    '@types/node@24.0.1',
    'a@1.0.0',
    'b@1.0.0',
    'b@2.0.0',
    'commander@14.0.3',
    'vitest@2.1.9',
  ]);
  const by = (k: string): AuditItem => items.find((i) => `${i.name}@${i.version}` === k)!;
  expect(by('vitest@2.1.9')).toMatchObject({ dev: true, optional: false, ecosystem: 'npm', source: 'lockfile' });
  expect(by('@esbuild/darwin-arm64@0.21.5')).toMatchObject({ dev: true, optional: true });
  // A runtime copy and a dev copy of one version: needed at runtime.
  expect(by('commander@14.0.3')).toMatchObject({ dev: false });
  expect(by('b@2.0.0').dev).toBe(false);
}

function reqBase002A2(): void {
  const f = path.join(tmp, 'v1-lock.json');
  fs.writeFileSync(f, JSON.stringify({
    lockfileVersion: 1,
    dependencies: {
      commander: { version: '14.0.3' },
      vitest: { version: '2.1.9', dev: true },
      '@types/node': { version: '24.0.1', dev: true },
      a: { version: '1.0.0', dependencies: { b: { version: '2.0.0' } } },
      b: { version: '1.0.0', dev: true },
      '@esbuild/darwin-arm64': { version: '0.21.5', dev: true, optional: true },
      'my-alias': { version: 'npm:real-pkg@3.1.0' },
    },
  }));
  const names = readLockfilePackages(f).map((i) => `${i.name}@${i.version}`);
  expect(names).toEqual(expect.arrayContaining(readLockfilePackages(lockV3()).map((i) => `${i.name}@${i.version}`)));
  expect(names).toContain('real-pkg@3.1.0');
  const v3 = path.join(tmp, 'alias-lock.json');
  fs.writeFileSync(v3, JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/my-alias': { name: 'real-pkg', version: '3.1.0' } } }));
  expect(readLockfilePackages(v3).map((i) => `${i.name}@${i.version}`)).toEqual(['real-pkg@3.1.0']);
}

function reqBase002A3(): void {
  const lockfile = path.join(ROOT, 'package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockfile, 'utf-8')) as { packages: Record<string, { version?: string; link?: boolean; name?: string }> };
  const expected = new Set<string>();
  for (const [key, e] of Object.entries(lock.packages)) {
    const i = key.lastIndexOf('node_modules/');
    if (i < 0 || e.link || !e.version) continue;
    expected.add(`${e.name ?? key.slice(i + 13)}@${e.version}`);
  }
  const inventory = buildInventory(lockfile, path.join(ROOT, 'nexus-tooling.json'));
  const fromLock = new Set(inventory.filter((i) => i.source === 'lockfile').map((i) => `${i.name}@${i.version}`));
  expect(fromLock).toEqual(expected);
  expect(inventory.filter((i) => i.source === 'tooling')).toHaveLength(loadToolingList(path.join(ROOT, 'nexus-tooling.json')).length);
  expect(() => buildInventory(path.join(tmp, 'nope.json'))).toThrow(/nope\.json/);
  fs.writeFileSync(path.join(tmp, 'bad.json'), '{not json');
  expect(() => buildInventory(path.join(tmp, 'bad.json'))).toThrow(/bad\.json/);
}

async function reqBase003A1(): Promise<void> {
  stub = await startStub(nexusHandler);
  const report = await runNexusAudit({
    settings: settings(stub.url, { npm: REPOS.npm }),
    items: [item('npm', 'left-pad', '1.3.0'), item('npm', 'left-pad', '1.2.0'), item('npm', 'left-pad', '9.9.9'), item('npm', '@acme/widget', '1.0.0')],
    lockfile: 'l',
    tooling: 't',
  });
  expect(report.items.map((i) => i.status)).toEqual(['available', 'available', 'missing', 'missing']);
  expect(report.items[2]!.reason).toMatch(/9\.9\.9 not held \(newest held: 1\.3\.0\)/);
  expect(stub.requests.map((r) => r.url).sort()).toEqual(['/repository/npm/@acme%2fwidget', '/repository/npm/left-pad']);
}

async function reqBase003A2(): Promise<void> {
  stub = await startStub(nexusHandler);
  const report = await runNexusAudit({
    settings: settings(stub.url, { maven: REPOS.maven }),
    items: [item('maven', 'org.junit.jupiter:junit-jupiter', '5.11.4'), item('maven', 'net.jqwik:jqwik', '1.9.2')],
    lockfile: 'l',
    tooling: 't',
    concurrency: 1,
  });
  expect(stub.requests.map((r) => r.url)).toEqual([
    '/repository/maven/org/junit/jupiter/junit-jupiter/5.11.4/junit-jupiter-5.11.4.pom',
    '/repository/maven/net/jqwik/jqwik/1.9.2/jqwik-1.9.2.pom',
  ]);
  expect(report.items.map((i) => i.status)).toEqual(['available', 'missing']);
}

async function reqBase003A3(): Promise<void> {
  stub = await startStub(nexusHandler);
  const report = await runNexusAudit({
    settings: settings(stub.url, { pypi: REPOS.pypi, go: REPOS.go }),
    items: [item('pypi', 'Typing_Extensions', '4.12.2'), item('pypi', 'Typing_Extensions', '4.99.0'), item('go', 'github.com/BurntSushi/toml', 'v1.4.0')],
    lockfile: 'l',
    tooling: 't',
    concurrency: 1,
  });
  expect(report.items.map((i) => i.status)).toEqual(['available', 'missing', 'available']);
  expect(stub.requests.map((r) => r.url)).toEqual([
    '/repository/pypi/simple/typing-extensions/',
    '/repository/pypi/simple/typing-extensions/',
    '/repository/go/github.com/!burnt!sushi/toml/@v/v1.4.0.info',
  ]);
}

async function reqBase003A4(): Promise<void> {
  stub = await startStub(nexusHandler);
  const dead = await deadEndpoint();
  const report = await runNexusAudit({
    settings: settings(stub.url, { npm: REPOS.npm }),
    items: [item('npm', 'locked', '1.0.0'), item('npm', 'flaky', '1.0.0')],
    lockfile: 'l',
    tooling: 't',
  });
  expect(report.items[0]).toMatchObject({ status: 'unchecked', reason: expect.stringMatching(/^auth/) });
  expect(report.items[1]).toMatchObject({ status: 'unchecked', reason: expect.stringMatching(/HTTP 503/) });
  const down = await runNexusAudit({ settings: settings(dead, { go: 'repository/go' }), items: [item('go', 'pgregory.net/rapid', 'v1.1.0')], lockfile: 'l', tooling: 't' });
  expect(down.items[0]).toMatchObject({ status: 'unchecked', reason: expect.stringMatching(/^network/) });
}

async function reqBase004A1(): Promise<void> {
  const cfg = path.join(tmp, 'home', '.specship', 'nexus.json');
  const r = await runCli(['nexus', 'connect', '--base-url', 'https://nexus.example.com', '--user', 'ci', '--token', TOKEN, '--npm', 'repository/npm-group'], cliEnv());
  expect(r.status).toBe(0);
  expect(r.stdout + r.stderr).not.toContain(TOKEN);
  expect(fs.statSync(cfg).mode & 0o777).toBe(0o600);
  expect(JSON.parse(fs.readFileSync(cfg, 'utf-8'))).toMatchObject({ baseUrl: 'https://nexus.example.com', user: 'ci', token: TOKEN, repositories: { npm: 'repository/npm-group' } });
  expect(resolveNexusSettings({ SPECSHIP_NEXUS_CONFIG: cfg }).repositories.npm).toBe('repository/npm-group');
  expect(resolveNexusSettings({ SPECSHIP_NEXUS_CONFIG: cfg, SPECSHIP_NEXUS_NPM: 'repository/npm-other' }).repositories.npm).toBe('repository/npm-other');
}

async function reqBase004A2(): Promise<void> {
  stub = await startStub(nexusHandler);
  const items = [item('npm', 'locked', '1.0.0')];
  await runNexusAudit({ settings: settings(stub.url, { npm: REPOS.npm }, { user: 'ci', token: TOKEN }), items, lockfile: 'l', tooling: 't' });
  await runNexusAudit({ settings: settings(stub.url, { npm: REPOS.npm }, { token: TOKEN }), items: [item('npm', 'left-pad', '1.3.0')], lockfile: 'l', tooling: 't' });
  await runNexusAudit({ settings: settings(stub.url, { npm: REPOS.npm }), items: [item('npm', 'left-pad', '1.3.0')], lockfile: 'l', tooling: 't' });
  expect(stub.requests[0]!.headers.authorization).toBe(`Basic ${Buffer.from(`ci:${TOKEN}`).toString('base64')}`);
  expect(stub.requests[1]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
  expect(stub.requests[2]!.headers.authorization).toBeUndefined();

  // End to end through the CLI: the token is in no output and no report.
  const lock = lockV3();
  const out = path.join(tmp, 'reports');
  const r = await runCli(['nexus', 'audit', '--path', tmp, '--lockfile', lock, '--out', out], cliEnv({ SPECSHIP_NEXUS_BASE_URL: stub.url, SPECSHIP_NEXUS_TOKEN: TOKEN, SPECSHIP_NEXUS_USER: 'ci', SPECSHIP_NEXUS_NPM: 'repository/locked-npm' }));
  expect(r.status).toBe(0);
  const basic = Buffer.from(`ci:${TOKEN}`).toString('base64');
  for (const text of [r.stdout, r.stderr, fs.readFileSync(path.join(out, 'nexus-audit.json'), 'utf-8'), fs.readFileSync(path.join(out, 'nexus-audit.md'), 'utf-8')]) {
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(basic);
  }
}

async function reqBase004A3(): Promise<void> {
  stub = await startStub(nexusHandler);
  const report = await runNexusAudit({
    settings: settings(stub.url, { npm: 'https://evil.example.org/repository/npm' }, { token: TOKEN }),
    items: [item('npm', 'left-pad', '1.3.0')],
    lockfile: 'l',
    tooling: 't',
  });
  expect(report.items[0]).toMatchObject({ status: 'unchecked', reason: expect.stringMatching(/host lock/) });
  expect(stub.requests).toHaveLength(0);
  for (const p of ['~/.specship/nexus.json', path.join(os.homedir(), '.specship', 'nexus.json')]) {
    const d = decideRead(p, []);
    expect(d.allow, p).toBe(false);
    expect(d.rule).toBe('G12');
  }
  // A relocated file (SPECSHIP_NEXUS_CONFIG) is guarded through the credential list.
  const moved = path.join(tmp, 'elsewhere', 'nexus.json');
  expect(credentialFilePaths({ SPECSHIP_NEXUS_CONFIG: moved })).toContain(moved);
  expect(credentialFilePaths({})).toContain(path.join(os.homedir(), '.specship', 'nexus.json'));
  expect(decideRead(moved, credentialFilePaths({ SPECSHIP_NEXUS_CONFIG: moved })).allow).toBe(false);
}

async function reqBase005A1(): Promise<void> {
  stub = await startStub(nexusHandler);
  const report = await runNexusAudit({
    settings: settings(stub.url, { npm: REPOS.npm }),
    items: buildInventory(lockV3(), path.join(ROOT, 'nexus-tooling.json')),
    lockfile: 'l',
    tooling: 't',
  });
  for (const i of report.items) {
    if (i.ecosystem === 'npm') expect(i.reason ?? '').not.toMatch(/repository configured/);
    else expect(i).toMatchObject({ status: 'unchecked', reason: `no ${i.ecosystem} repository configured` });
  }
  expect(report.items.find((i) => i.name === 'commander')).toMatchObject({ status: 'available' });
  expect(report.summary.byEcosystem.maven.unchecked).toBeGreaterThan(0);
}

async function reqBase005A2(): Promise<void> {
  stub = await startStub(nexusHandler);
  const out = path.join(tmp, 'out');
  const tooling = path.join(tmp, 'tools.json');
  fs.writeFileSync(tooling, JSON.stringify({ tools: [{ language: 'java', tool: 'jqwik', ecosystem: 'maven', name: 'net.jqwik:jqwik', version: '1.9.2' }, { language: 'go', tool: 'rapid', ecosystem: 'go', name: 'pgregory.net/rapid', version: 'v1.1.0' }] }));
  const r = await runCli(['nexus', 'audit', '--path', tmp, '--lockfile', lockV3(), '--tooling', tooling, '--out', out], cliEnv({ SPECSHIP_NEXUS_BASE_URL: stub.url, SPECSHIP_NEXUS_NPM: REPOS.npm, SPECSHIP_NEXUS_MAVEN: REPOS.maven }));
  expect(r.status).toBe(0);
  const md = fs.readFileSync(path.join(out, 'nexus-audit.md'), 'utf-8');
  const doc = JSON.parse(fs.readFileSync(path.join(out, 'nexus-audit.json'), 'utf-8'));
  expect(doc.schema).toBe('specship.nexus-audit/1');
  expect(md).toMatch(/\| Ecosystem \| Repository \| Available \| Missing \| Unchecked \|/);
  expect(md).toMatch(/## Onboarding requests \(\d+\)[\s\S]*`maven net\.jqwik:jqwik@1\.9\.2` \(java: jqwik\)/);
  expect(md).toMatch(/## Unchecked \(1\)[\s\S]*`go pgregory\.net\/rapid@v1\.1\.0` \(go: rapid\) — no go repository configured/);
  expect(renderNexusAuditMarkdown(doc)).toBe(md);
}

async function reqBase005A3(): Promise<void> {
  stub = await startStub(nexusHandler);
  const tooling = path.join(tmp, 'tools.json');
  const lock = path.join(tmp, 'small-lock.json');
  fs.writeFileSync(lock, JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/left-pad': { version: '1.3.0' } } }));
  fs.writeFileSync(tooling, JSON.stringify({ tools: [{ ecosystem: 'maven', name: 'net.jqwik:jqwik', version: '1.9.2' }] }));
  const env = cliEnv({ SPECSHIP_NEXUS_BASE_URL: stub.url, SPECSHIP_NEXUS_NPM: REPOS.npm, SPECSHIP_NEXUS_MAVEN: REPOS.maven });
  const base = ['nexus', 'audit', '--path', tmp, '--lockfile', lock, '--tooling', tooling, '--out', path.join(tmp, 'o')];
  expect((await runCli(base, env)).status).toBe(0);
  expect((await runCli([...base, '--fail-on-gaps'], env)).status).toBe(1);
  fs.writeFileSync(tooling, JSON.stringify({ tools: [{ ecosystem: 'maven', name: 'org.junit.jupiter:junit-jupiter', version: '5.11.4' }] }));
  const clean = await runCli([...base, '--fail-on-gaps', '--json'], env);
  expect(clean.status).toBe(0);
  expect(auditHasGaps(JSON.parse(clean.stdout))).toBe(false);
}

async function reqBase005A4(): Promise<void> {
  const lock = path.join(tmp, 'small-lock.json');
  const tooling = path.join(tmp, 'tools.json');
  fs.writeFileSync(lock, JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/left-pad': { version: '1.3.0' } } }));
  fs.writeFileSync(tooling, JSON.stringify({ tools: [{ ecosystem: 'maven', name: 'net.jqwik:jqwik', version: '1.9.2' }] }));
  const r = await runCli(['nexus', 'audit', '--path', tmp, '--lockfile', lock, '--tooling', tooling, '--out', path.join(tmp, 'o')], cliEnv());
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).toMatch(/Nexus is not configured, so nothing was checked.*optional.*specship nexus connect/s);
  expect(r.stdout).not.toMatch(/Nexus holds every checked item/);
  expect(r.stdout).toMatch(/No item was checked/);
}

describe('BASE-DOC — Nexus audit', () => {
  it('REQ-BASE-005.A4: with no Nexus configured the report says so and claims nothing', reqBase005A4);
  it('REQ-BASE-001.A1: nexus-tooling.json names each language\'s test tooling at an exact version and ships', reqBase001A1);
  it('REQ-BASE-001.A2: a bad tooling entry is refused naming the entry', reqBase001A2);
  it('REQ-BASE-002.A1: a v3 lockfile lists each package version once with dev and optional marks', reqBase002A1);
  it('REQ-BASE-002.A2: a v1 lockfile gives the same list and aliases use the real name', reqBase002A2);
  it('REQ-BASE-002.A3: this repo\'s lockfile and tooling list are fully inventoried; a bad lockfile is an error', reqBase002A3);
  it('REQ-BASE-003.A1: npm metadata decides available or missing, one request per name', reqBase003A1, 20_000);
  it('REQ-BASE-003.A2: Maven is checked by its POM path', reqBase003A2, 20_000);
  it('REQ-BASE-003.A3: PyPI by the simple index page and Go by the escaped .info path', reqBase003A3, 20_000);
  it('REQ-BASE-003.A4: auth, 5xx and network failures are unchecked, not missing', reqBase003A4, 20_000);
  it('REQ-BASE-004.A1: nexus connect saves an owner-only file and env vars override it', reqBase004A1, 30_000);
  it('REQ-BASE-004.A2: basic, bearer or no auth header, and the token is in no output or report', reqBase004A2, 30_000);
  it('REQ-BASE-004.A3: a repository off the base host is refused by the host lock; G12 guards nexus.json', reqBase004A3, 20_000);
  it('REQ-BASE-005.A1: an ecosystem with no repository makes its items unchecked with the reason', reqBase005A1, 20_000);
  it('REQ-BASE-005.A2: the JSON and Markdown reports are written with counts, onboarding and unchecked sections', reqBase005A2, 30_000);
  it('REQ-BASE-005.A3: the audit exits 0 on gaps unless --fail-on-gaps', reqBase005A3, 60_000);
});

