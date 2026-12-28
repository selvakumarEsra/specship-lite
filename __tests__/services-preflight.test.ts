/**
 * REQ-SVC-020 — every service is checked before it starts and the result is
 * kept in `.specship/services-plan.json`; REQ-SVC-021 — `specship services
 * save` records detected plans in specship.config.json, from the developer's
 * terminal only (specs/lite-service-tools.md).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { serviceScope, checkCatalog, catalog } from '../src/mcp/service-tools';
import { checkService, missingMavenSiblings } from '../src/services/preflight';
import { loadServiceRules } from '../src/services/policy';
import { ToolHandler } from '../src/mcp/tools';
import { stopService } from '../src/services/manager';

const BIN = path.resolve(__dirname, '..', 'dist', 'bin', 'specship.js');
const T = 90_000;
const POSIX = process.platform !== 'win32';
let base: string;
let origCwd: string;
const origEnv = { ...process.env };
const cleanup: (() => void | Promise<void>)[] = [];

const write = (rel: string, body: string, mode?: number): string => {
  const file = path.join(base, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, mode !== undefined ? { mode } : undefined);
  return file;
};
const config = (services: Record<string, unknown>): void => { write('specship.config.json', JSON.stringify({ services }, null, 2)); };

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
  });
}

async function ctxOf(folder = base) {
  const s = await serviceScope(folder, undefined);
  if (!s.ok) throw new Error(s.reason);
  return s.ctx;
}

/** Run the CLI with no agent markers unless `env` adds one. */
function cli(args: string[], env: Record<string, string> = {}): { code: number | null; out: string } {
  const clean = { ...process.env, SPECSHIP_NO_DAEMON: '1', ...env };
  if (!('SPECSHIP_AGENT_TOOL' in env)) delete clean.SPECSHIP_AGENT_TOOL;
  delete clean.GEMINI_CLI;
  const r = spawnSync(process.execPath, ['--liftoff-only', BIN, ...args], { cwd: base, env: clean, encoding: 'utf8', timeout: 120_000 });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-svc-pre-')));
  origCwd = process.cwd();
  process.chdir(base);
});

afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) { try { await c(); } catch { /* best effort */ } }
  process.chdir(origCwd);
  process.env = { ...origEnv };
  fs.rmSync(base, { recursive: true, force: true });
});

// ------------------------------------------------------------------ REQ-SVC-020

const SPRING_PLUGIN = '<build><plugins><plugin><groupId>org.springframework.boot</groupId><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build>';

/** infra-service: an aggregator with `common` and the Spring Boot module `staticdata`. */
function multiModule(): { repo: string; staticdata: string } {
  write('infra-service/pom.xml', `<project><groupId>com.acme</groupId><artifactId>infra</artifactId><version>1.0.0</version><packaging>pom</packaging>
<modules><module>common</module><module>staticdata</module></modules></project>`);
  write('infra-service/common/pom.xml', `<project><parent><groupId>com.acme</groupId><artifactId>infra</artifactId><version>1.0.0</version></parent>
<artifactId>common</artifactId></project>`);
  write('infra-service/staticdata/pom.xml', `<project><parent><groupId>com.acme</groupId><artifactId>infra</artifactId><version>1.0.0</version></parent>
<artifactId>staticdata</artifactId>
<dependencies>
  <dependency><groupId>\${project.groupId}</groupId><artifactId>common</artifactId><version>\${project.version}</version></dependency>
  <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency>
</dependencies>${SPRING_PLUGIN}</project>`);
  const repo = path.join(base, 'm2repo');
  fs.mkdirSync(repo);
  process.env.MAVEN_OPTS = `-Dmaven.repo.local=${repo}`;
  return { repo, staticdata: path.join(base, 'infra-service', 'staticdata') };
}

async function reqSvc020A1(): Promise<void> {
  const { repo, staticdata } = multiModule();
  expect(missingMavenSiblings(staticdata, base, repo)).toEqual({ parent: path.join(base, 'infra-service'), missing: ['common'] });
  const ctx = await ctxOf();
  const checked = await checkCatalog(ctx);
  const plan = JSON.parse(fs.readFileSync(path.join(base, '.specship', 'services-plan.json'), 'utf8'));
  const sd = plan.services.find((s: { folder: string }) => s.folder === 'infra-service/staticdata');
  expect(sd.status).toBe('problems');
  const sibling = sd.problems.find((p: string) => p.includes('sibling module common'));
  expect(sibling).toContain(path.join(base, 'infra-service'));
  expect(sibling).toContain('mvn install -DskipTests');
  expect(checked.services).toEqual(plan.services);
  // Once installed, the sibling problem is gone.
  write('m2repo/com/acme/common/1.0.0/common-1.0.0.pom', '<project/>');
  const again = await checkCatalog(ctx);
  expect(again.services.find((s) => s.folder === 'infra-service/staticdata')!.problems.some((p) => p.includes('sibling'))).toBe(false);
}

async function reqSvc020A2(): Promise<void> {
  const port = await freePort();
  config({ define: { ghost: { folder: '.', command: ['no-such-program-xyz'], port } } });
  write('pom.xml', `<project><groupId>g</groupId><artifactId>a</artifactId><version>1</version>${SPRING_PLUGIN}</project>`);
  const ctx = await ctxOf();
  const { plans } = catalog(ctx);
  const ghost = await checkService(plans.find((p) => p.id === 'ghost')!, ctx.root);
  expect(ghost.status).toBe('problems');
  expect(ghost.problems).toContain('The program "no-such-program-xyz" is not installed or not on PATH.');
  const app = plans.find((p) => p.kind === 'spring-boot-maven')!;
  const emptyJdk = fs.mkdtempSync(path.join(base, 'jdk-'));
  const badHome = await checkService(app, ctx.root, { ...process.env, JAVA_HOME: emptyJdk });
  expect(badHome.problems.some((p) => p.includes(`JAVA_HOME is ${emptyJdk}, which has no bin/java`))).toBe(true);
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: emptyJdk };
  delete env.JAVA_HOME;
  const noJava = await checkService(app, ctx.root, env);
  expect(noJava.problems).toContain('No Java runtime: set JAVA_HOME to a JDK or put java on PATH.');
}

const SERVER_JS = "require('http').createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT), '127.0.0.1');\n";

async function reqSvc020A3(): Promise<void> {
  const held = await freePort();
  const server = net.createServer();
  await new Promise<void>((r) => server.listen(held, '127.0.0.1', r));
  cleanup.push(() => { server.close(); });
  const mine = await freePort();
  write('server.js', SERVER_JS);
  config({ define: { taken: { folder: '.', command: ['node', 'server.js'], port: held }, api: { folder: '.', command: ['node', 'server.js'], port: mine } } });
  const started = await new ToolHandler(null).execute('specship_yolo_service_start', { id: 'api' });
  expect(started.isError, started.content[0]!.text).toBeFalsy();
  cleanup.push(async () => { await stopService(base, 'api'); });
  const { services } = await checkCatalog(await ctxOf());
  const taken = services.find((s) => s.id === 'taken')!;
  expect(taken.status).toBe('problems');
  expect(taken.problems.some((p) => p.startsWith(`port ${held} is already in use`))).toBe(true);
  const api = services.find((s) => s.id === 'api')!;
  expect(api).toMatchObject({ status: 'running', problems: [] });
}

function nodeService(script = 'node server.js'): void {
  write('package.json', JSON.stringify({ name: 'api', dependencies: { express: '4' }, scripts: { dev: script } }));
  write('server.js', SERVER_JS);
}

async function reqSvc020A4(): Promise<void> {
  nodeService();
  const { services } = await checkCatalog(await ctxOf());
  expect(services).toHaveLength(1);
  expect(services[0]!.problems).toContain(`Dependencies are not installed: run npm install in ${base}.`);
  fs.mkdirSync(path.join(base, 'node_modules'));
  const again = await checkCatalog(await ctxOf());
  expect(again.services[0]!.problems.some((p) => p.includes('npm install'))).toBe(false);
}

async function reqSvc020A5(): Promise<void> {
  nodeService();
  const r = cli(['init']);
  expect(r.code, r.out).toBe(0);
  expect(fs.existsSync(path.join(base, '.specship', 'services-plan.json'))).toBe(true);
  expect(r.out).toMatch(/app \(node, port 3000, \.\): problems/);
  expect(r.out).toContain('Dependencies are not installed');
}

async function reqSvc020A6(): Promise<void> {
  nodeService('node -e "process.exit(1)"');
  const port = await freePort();
  const r = await new ToolHandler(null).execute('specship_yolo_service_start', { id: 'app', port });
  expect(r.isError).toBe(true);
  const text = r.content[0]!.text;
  expect(text).toMatch(/exited with code 1 before it was ready/);
  expect(text).toMatch(/Checks before start found:\n- Dependencies are not installed: run npm install in /);
}

// ------------------------------------------------------------------ REQ-SVC-021

/** A Maven service with a wrapper at the root and a Vite frontend in web/. */
function saveProject(): void {
  write('pom.xml', `<project><groupId>g</groupId><artifactId>a</artifactId><version>1</version>${SPRING_PLUGIN}</project>`);
  write(POSIX ? 'mvnw' : 'mvnw.cmd', POSIX ? '#!/bin/sh\n' : '@echo off\n', 0o755);
  write('web/vite.config.js', 'export default { server: { port: 5199 } };\n');
  write('web/package.json', JSON.stringify({ name: 'web', devDependencies: { vite: '5' } }));
  write('web/node_modules/vite/package.json', JSON.stringify({ name: 'vite', bin: { vite: 'bin/vite.js' } }));
  write('web/node_modules/vite/bin/vite.js', '');
}

async function reqSvc021A1(): Promise<void> {
  saveProject();
  const r = cli(['services', 'save', base]);
  expect(r.code, r.out).toBe(0);
  expect(r.out).toContain('Added to');
  const raw = fs.readFileSync(path.join(base, 'specship.config.json'), 'utf8');
  expect(raw).not.toContain(base);
  expect(raw).not.toContain(process.execPath);
  const define = JSON.parse(raw).services.define;
  expect(define.app).toMatchObject({ folder: '.', command: ['./mvnw', '-B', 'spring-boot:run', '-Dspring-boot.run.arguments=--server.port=8080'], port: 8080, health: '/actuator/health' });
  expect(define.web).toMatchObject({ folder: 'web', port: 5199, health: '/' });
  expect(define.web.command.slice(0, 2)).toEqual(['node', 'node_modules/vite/bin/vite.js']);
  expect(define.web.dependsOn).toEqual(['app']);
  // The written entries are valid configuration, and detection still sees them as the same services.
  expect(loadServiceRules(base).warnings).toEqual([]);
  const plans = catalog(await ctxOf()).plans;
  expect(plans.map((p) => [p.id, p.source])).toEqual([['app', 'detected+declared'], ['web', 'detected+declared']]);
}

async function reqSvc021A2(): Promise<void> {
  saveProject();
  const before = { other: { keep: true }, services: { memoryMb: 512, define: { app: { port: 9999, command: ['./mvnw', 'spring-boot:run', '-Pdev'] } } } };
  write('specship.config.json', JSON.stringify(before, null, 2));
  const r = cli(['services', 'save']);
  expect(r.code, r.out).toBe(0);
  expect(r.out).toMatch(/kept as they are: app/);
  const after = JSON.parse(fs.readFileSync(path.join(base, 'specship.config.json'), 'utf8'));
  expect(after.other).toEqual({ keep: true });
  expect(after.services.memoryMb).toBe(512);
  expect(after.services.define.app).toEqual(before.services.define.app);
  expect(Object.keys(after.services.define)).toEqual(['app', 'web']);
}

async function reqSvc021A3(): Promise<void> {
  saveProject();
  write('specship.config.json', '{ "services": { ');
  const r = cli(['services', 'save']);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/is not valid JSON/);
  expect(fs.readFileSync(path.join(base, 'specship.config.json'), 'utf8')).toBe('{ "services": { ');
}

async function reqSvc021A4(): Promise<void> {
  saveProject();
  const r = cli(['services', 'save'], { SPECSHIP_AGENT_TOOL: '1' });
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/refused: it is running inside a coding agent's shell/);
  expect(fs.existsSync(path.join(base, 'specship.config.json'))).toBe(false);
}

describe('checks before a service starts (REQ-SVC-020)', () => {
  it('REQ-SVC-020.A1: a Maven module missing a sibling in the local repository is named with the parent to install', reqSvc020A1, T);
  it('REQ-SVC-020.A2: a missing program and a missing Java runtime are named', reqSvc020A2, T);
  it('REQ-SVC-020.A3: a held port is a problem; a service SpecShip runs is running', reqSvc020A3, T);
  it('REQ-SVC-020.A4: a Node service without node_modules says to run npm install', reqSvc020A4, T);
  it('REQ-SVC-020.A5: specship init writes the plan file and prints each service', reqSvc020A5, 180_000);
  it('REQ-SVC-020.A6: a failed start ends with the checks', reqSvc020A6, T);
});

describe('specship services save (REQ-SVC-021)', () => {
  it('REQ-SVC-021.A1: detected plans are saved with no machine-specific path', reqSvc021A1, 180_000);
  it('REQ-SVC-021.A2: declared ids and other settings are kept', reqSvc021A2, 180_000);
  it('REQ-SVC-021.A3: an invalid file is refused and left as it was', reqSvc021A3, 180_000);
  it('REQ-SVC-021.A4: refused inside an agent shell', reqSvc021A4, 180_000);
});
