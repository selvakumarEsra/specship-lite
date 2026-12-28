/**
 * SVC-DOC — the pure rules of the yolo service tools: detection, ports,
 * start order, commands, stop decisions, HTTP targets, proxy alignment,
 * Docker arguments, bundle ranking and PNG handling. One property per rule
 * plus the examples that need no running service; the tools themselves run in
 * services-tools.test.ts.
 */

import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import fc from 'fast-check';
import * as zlib from 'zlib';
import { detectServices, fsTree, planService, readConfiguredPort, SKIPPED_FOLDERS, type TreeView, type PortFormat } from '../src/services/detect';
import {
  clampLogLines, decideComposeArgs, decideServiceCommand, decideStop, isContainerName, loadServiceRules, rankBundleFiles,
  SERVICE_RUNTIMES, startOrder,
} from '../src/services/policy';
import { decideHttpTarget } from '../src/services/http';
import { alignProxyPorts, findProxyTargets } from '../src/services/proxy';
import { comparePixels, decodePng, encodePng, type Image } from '../src/services/png';

// ------------------------------------------------------------------ an in-memory project

/** A TreeView over `files` (POSIX path → text); `order` permutes listings. */
function memTree(files: Record<string, string>, order: (names: string[]) => string[] = (n) => n): TreeView {
  const dirs = new Set<string>(['']);
  for (const f of Object.keys(files)) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  return {
    list(rel) {
      if (!dirs.has(rel)) return null;
      const prefix = rel ? `${rel}/` : '';
      const names = new Map<string, boolean>();
      for (const p of [...Object.keys(files), ...dirs]) {
        if (!p.startsWith(prefix) || p === rel) continue;
        const rest = p.slice(prefix.length);
        if (!rest) continue;
        const name = rest.split('/')[0]!;
        names.set(name, names.get(name) || rest.includes('/') || dirs.has(prefix + name));
      }
      return order([...names.keys()]).map((name) => ({ name, dir: names.get(name)! }));
    },
    read(rel) {
      return files[rel] ?? null;
    },
  };
}

const SPRING_POM = '<project><build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build></project>';
const QUARKUS_POM = '<project><build><plugins><plugin><artifactId>quarkus-maven-plugin</artifactId></plugin></plugins></build></project>';
const LIB_POM = '<project><artifactId>core</artifactId></project>';
const pkg = (deps: Record<string, string>, extra: Record<string, unknown> = {}): string => JSON.stringify({ name: 'x', dependencies: deps, ...extra });

// ------------------------------------------------------------------ REQ-SVC-002

const MARKERS: [string, string][] = [
  ['pom.xml', SPRING_POM], ['pom.xml', LIB_POM], ['go.mod', 'module x'], ['main.go', 'package main\nfunc main() {}'],
  ['main.go', 'package lib'], ['manage.py', ''], ['package.json', pkg({ express: '4' })], ['package.json', pkg({ lodash: '4' })],
  ['vite.config.ts', 'export default {}'], ['angular.json', '{}'], ['requirements.txt', 'fastapi'], ['main.py', 'app = FastAPI()'],
];

async function reqSvc002P1(): Promise<void> {
  const name = fc.oneof(fc.stringMatching(/^[a-z]{1,5}$/), fc.constantFrom(...SKIPPED_FOLDERS));
  const folder = fc.array(name, { minLength: 0, maxLength: 3 }).map((a) => a.join('/'));
  const tree = fc.array(fc.tuple(folder, fc.subarray(MARKERS, { maxLength: 2 })), { maxLength: 12 });
  fc.assert(
    fc.property(tree, fc.integer(), (entries, seed) => {
      const files: Record<string, string> = {};
      for (const [f, markers] of entries) for (const [m, body] of markers) files[f ? `${f}/${m}` : m] = body;
      const shuffle = (names: string[]): string[] => {
        const a = [...names];
        let s = seed;
        for (let i = a.length - 1; i > 0; i--) {
          s = (s * 1103515245 + 12345) & 0x7fffffff;
          const j = s % (i + 1);
          [a[i], a[j]] = [a[j]!, a[i]!];
        }
        return a;
      };
      const plain = detectServices(memTree(files));
      const shuffled = detectServices(memTree(files, shuffle));
      expect(shuffled).toEqual(plain);
      expect(new Set(plain.map((s) => s.id)).size).toBe(plain.length);
      for (const s of plain) {
        const segs = s.folder ? s.folder.split('/') : [];
        expect(segs.length).toBeLessThanOrEqual(2);
        expect(segs.some((x) => SKIPPED_FOLDERS.includes(x))).toBe(false);
      }
    }),
    { numRuns: 500 },
  );
}

async function reqSvc002A1(): Promise<void> {
  const s = detectServices(memTree({ 'backend/pom.xml': SPRING_POM, 'frontend/vite.config.ts': 'export default {}', 'frontend/package.json': pkg({ react: '18', vite: '5' }) }));
  expect(s.map((x) => [x.id, x.kind, x.role])).toEqual([['backend', 'spring-boot-maven', 'backend'], ['frontend', 'vite', 'frontend']]);
}

async function reqSvc002A2(): Promise<void> {
  const parent = '<project><packaging>pom</packaging><modules><module>core</module><module>api</module></modules><build><pluginManagement><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></pluginManagement></build></project>';
  const s = detectServices(memTree({ 'pom.xml': parent, 'core/pom.xml': LIB_POM, 'api/pom.xml': SPRING_POM }));
  expect(s.map((x) => x.id)).toEqual(['api']);
}

async function reqSvc002A3(): Promise<void> {
  const cases: [Record<string, string>, string][] = [
    [{ 'go.mod': 'module x', 'cmd/server/main.go': 'package main' }, 'go'],
    [{ 'Cargo.toml': '[package]\nname="x"\n[dependencies]\naxum = "0.7"', 'src/main.rs': 'fn main(){}' }, 'rust'],
    [{ 'manage.py': '#!/usr/bin/env python' }, 'django'],
    [{ 'pyproject.toml': 'dependencies = ["fastapi"]', 'app/main.py': 'app = FastAPI()' }, 'fastapi'],
    [{ 'requirements.txt': 'Flask==3', 'app.py': 'app = Flask(__name__)' }, 'flask'],
    [{ 'Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>' }, 'aspnet'],
    [{ 'package.json': pkg({ express: '4' }) }, 'node'],
    [{ 'angular.json': '{}', 'package.json': pkg({ '@angular/core': '17' }) }, 'angular'],
    [{ 'next.config.mjs': 'export default {}', 'package.json': pkg({ next: '14', react: '18' }) }, 'next'],
    [{ 'package.json': pkg({ 'react-scripts': '5', react: '18' }) }, 'cra'],
    [{ 'build.gradle.kts': 'plugins { id("org.springframework.boot") version "3.2.0" }' }, 'spring-boot-gradle'],
    [{ 'pom.xml': QUARKUS_POM }, 'quarkus-maven'],
  ];
  for (const [files, kind] of cases) {
    const s = detectServices(memTree(Object.fromEntries(Object.entries(files).map(([k, v]) => [`svc/${k}`, v]))));
    expect(s.map((x) => x.kind), kind).toEqual([kind]);
  }
}

async function reqSvc002A4(): Promise<void> {
  const s = detectServices(memTree({
    'lib/pom.xml': LIB_POM,
    'gomod/go.mod': 'module x', 'gomod/util.go': 'package util',
    'tools/package.json': pkg({ lodash: '4' }),
    'node_modules/x/pom.xml': SPRING_POM,
    'a/b/c/pom.xml': SPRING_POM,
    'gr/build.gradle': "plugins { id 'org.springframework.boot' version '3.2.0' apply false }",
  }));
  expect(s).toEqual([]);
}

// ------------------------------------------------------------------ REQ-SVC-003

function portText(format: PortFormat, key: string, others: string[], value: string | null, depth: number, at: number): string {
  let line: string | null = null;
  if (value !== null) {
    if (format === 'properties') line = `${key}=${value}`;
    else if (format === 'vite') line = null;
    else {
      const parts = key.split('.');
      const levels = Math.min(depth, parts.length - 1);
      const heads = parts.slice(0, levels);
      const leaf = parts.slice(levels).join('.');
      line = [...heads.map((h, i) => `${'  '.repeat(i)}${h}:`), `${'  '.repeat(levels)}${leaf}: ${value}`].join('\n');
    }
  }
  if (format === 'vite') {
    const port = value === null ? '' : `port: ${value}, `;
    return `import { defineConfig } from 'vite'\n${others.join('\n')}\nexport default defineConfig({\n  plugins: [],\n  server: { host: true, ${port}proxy: { '/api': { target: 'http://localhost:8080', changeOrigin: true } } },\n  preview: { port: 4173 },\n})\n`;
  }
  const blocks = [...others];
  if (line !== null) blocks.splice(Math.min(at, blocks.length), 0, line);
  return blocks.join('\n') + '\n';
}

async function reqSvc003P1(): Promise<void> {
  const OTHERS: Record<PortFormat, string[]> = {
    properties: ['spring.application.name=demo', 'management.server.port=9001', '# server.port=1234', 'logging.level.root=INFO'],
    yaml: ['spring:\n  application:\n    name: demo', 'management:\n  server:\n    port: 9001', 'logging:\n  level:\n    root: INFO', '# port: 1111'],
    vite: ['// server port 1234', 'const x = { port: 9999 }'],
  };
  const value = fc.oneof(fc.integer({ min: -5, max: 70000 }).map(String), fc.constantFrom('abc', '${PORT:8080}', ''));
  fc.assert(
    fc.property(fc.constantFrom<PortFormat>('properties', 'yaml', 'vite'), fc.constantFrom('server.port', 'quarkus.http.port'), fc.integer({ min: 0, max: 6 }),
      fc.option(value, { nil: null }), fc.integer({ min: 0, max: 2 }), fc.nat(10), fc.integer({ min: 1000, max: 9000 }),
      (format, key0, nOthers, v, depth, at, dflt) => {
        const key = format === 'vite' ? 'server.port' : key0;
        const others = Array.from({ length: nOthers }, (_, i) => OTHERS[format][i % OTHERS[format].length]!);
        const text = portText(format, key, others, v, depth, at);
        const valid = v !== null && /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 65535;
        expect(readConfiguredPort(format, key, text, dflt)).toBe(valid ? Number(v) : dflt);
      }),
    { numRuns: 1500 },
  );
}

let tmp: string | null = null;
afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = null; });
const makeTmp = (files: Record<string, string>): string => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-svc-')));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, rel), body);
  }
  return tmp;
};
const planFor = (root: string, port?: number) => {
  const tree = fsTree(root);
  const svc = detectServices(tree)[0]!;
  return planService(tree, svc, root, { root, port, platform: 'linux' });
};

async function reqSvc003A1(): Promise<void> {
  const root = makeTmp({ 'pom.xml': SPRING_POM, mvnw: '#!/bin/sh', 'src/main/resources/application.yml': 'spring:\n  application:\n    name: d\nserver:\n  port: 9090\n' });
  const p = planFor(root);
  expect(p.command).toBe(path.join(root, 'mvnw'));
  expect(p.args).toContain('spring-boot:run');
  expect(p.args).toContain('-Dspring-boot.run.arguments=--server.port=9090');
  expect([p.port, p.health]).toEqual([9090, '/actuator/health']);
}

async function reqSvc003A2(): Promise<void> {
  const root = makeTmp({ 'requirements.txt': 'fastapi\nuvicorn', 'main.py': 'from fastapi import FastAPI\napp = FastAPI()\n', '.venv/bin/python': '' });
  const p = planFor(root);
  expect(p.command).toBe(path.join(root, '.venv', 'bin', 'python'));
  expect(p.args.slice(0, 3)).toEqual(['-m', 'uvicorn', 'main:app']);
  expect(p.port).toBe(8000);
}

async function reqSvc003A3(): Promise<void> {
  for (const v of ['0', '70000', 'abc', '${PORT}']) {
    const root = makeTmp({ 'pom.xml': SPRING_POM, 'src/main/resources/application.properties': `server.port=${v}\n` });
    expect(planFor(root).port, v).toBe(8080);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function reqSvc003A4Plan(): Promise<void> {
  const root = makeTmp({ 'vite.config.ts': 'export default { server: { port: 3001 } }', 'node_modules/vite/package.json': JSON.stringify({ name: 'vite', bin: { vite: 'bin/vite.js' } }) });
  expect(planFor(root).port).toBe(3001);
  const p = planFor(root, 5200);
  expect(p.port).toBe(5200);
  expect(p.args).toEqual([path.join(root, 'node_modules', 'vite', 'bin/vite.js'), '--port', '5200', '--strictPort', '--host', '127.0.0.1']);
}

// ------------------------------------------------------------------ REQ-SVC-004

function hasCycleOrUnknown(services: { id: string; dependsOn: string[] }[]): boolean {
  const ids = new Map(services.map((s) => [s.id, s.dependsOn]));
  if (services.some((s) => s.dependsOn.some((d) => !ids.has(d)))) return true;
  const state = new Map<string, number>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    const cyc = ids.get(id)!.some(visit);
    state.set(id, 2);
    return cyc;
  };
  return services.some((s) => visit(s.id));
}

async function reqSvc004P1(): Promise<void> {
  const ID = fc.stringMatching(/^[a-e][0-9]$/);
  fc.assert(
    fc.property(fc.uniqueArray(ID, { maxLength: 8 }).chain((ids) => fc.tuple(fc.constant(ids),
      fc.array(fc.array(fc.constantFrom(...ids, 'zz9'), { maxLength: 3 }), { minLength: ids.length, maxLength: ids.length }))),
      ([ids, deps]) => {
        const services = ids.map((id, i) => ({ id, dependsOn: [...new Set(deps[i]!)] }));
        const d = startOrder(services);
        expect(!d.allow).toBe(hasCycleOrUnknown(services));
        if (d.allow) {
          expect([...d.value].sort()).toEqual([...ids].sort());
          for (const s of services) for (const dep of s.dependsOn) expect(d.value.indexOf(dep)).toBeLessThan(d.value.indexOf(s.id));
        }
      }),
    { numRuns: 1500 },
  );
}

async function reqSvc004A3(): Promise<void> {
  const loop = startOrder([{ id: 'a', dependsOn: ['b'] }, { id: 'b', dependsOn: ['a'] }]);
  expect(!loop.allow && loop.reason).toMatch(/a, b form a loop/);
  const unknown = startOrder([{ id: 'web', dependsOn: ['nope'] }]);
  expect(!unknown.allow && unknown.reason).toMatch(/web → nope/);
}

async function reqSvc004A4Rules(): Promise<void> {
  const root = makeTmp({ 'specship.config.json': JSON.stringify({ services: { define: {
    ok: { folder: 'x', command: ['node', 'a.js'], port: 4000 },
    out: { folder: '../elsewhere', command: ['node'], port: 1 },
    cmd: { command: 'node a.js' },
    port: { port: 70000 },
  } } }) });
  const r = loadServiceRules(root);
  expect(Object.keys(r.define)).toEqual(['ok']);
  expect(r.warnings.join(' ')).toMatch(/specship\.config\.json/);
  for (const id of ['out', 'cmd', 'port']) expect(r.warnings.join(' ')).toContain(`services.define.${id}`);
}

// ------------------------------------------------------------------ REQ-SVC-005

const FOLDER = '/proj';
const PROJECT_FILES = ['run.sh', 'scripts/start.js'];
const isFile = (p: string): boolean => PROJECT_FILES.some((f) => path.resolve(FOLDER, f) === p);
const INLINE: Record<string, string[]> = { node: ['-e', '-p', '--eval', '--print'], bun: ['-e', '-p', '--eval', '--print'], deno: ['eval'], python: ['-c'], python3: ['-c'], py: ['-c'], ruby: ['-e'], php: ['-r'] };

async function reqSvc005P1(): Promise<void> {
  const first = fc.constantFrom(...SERVICE_RUNTIMES, 'sh', 'bash', 'cmd', 'powershell', 'env', 'sudo', './run.sh', 'scripts/start.js', 'missing.js', './missing.sh', '../outside.sh', '/etc/x');
  const rest = fc.array(fc.constantFrom('server.js', '--port', '8080', '-e', '-c', '--eval', '-r', 'eval', 'publish', 'deploy', 'release:prepare', 'nuget', 'push', 'publishToMavenLocal', 'run'), { maxLength: 4 });
  fc.assert(
    fc.property(first, rest, (f, r) => {
      const file = path.resolve(FOLDER, f);
      const firstOk = SERVICE_RUNTIMES.includes(f) || ((f.includes('/') || f.startsWith('.')) && file.startsWith(FOLDER + '/') && isFile(file));
      const rt = path.basename(f).toLowerCase();
      const inline = (INLINE[rt] ?? []).some((flag) => r.includes(flag));
      const publishes = (['npm', 'yarn', 'pnpm', 'bun', 'cargo'].includes(rt) && r.includes('publish'))
        || (rt === 'mvn' && r.some((a) => a === 'deploy' || a.startsWith('release:')))
        || (rt === 'gradle' && r.some((a) => a.startsWith('publish')))
        || (rt === 'dotnet' && r.some((a, i) => a === 'nuget' && r[i + 1] === 'push'));
      expect(decideServiceCommand([f, ...r], FOLDER, isFile).allow).toBe(firstOk && !inline && !publishes);
    }),
    { numRuns: 3000 },
  );
}

async function reqSvc005A2Rules(): Promise<void> {
  for (const cmd of [['bash', '-c', 'echo'], ['node', '-e', 'x'], ['npm', 'publish'], ['../outside/run']]) {
    expect(decideServiceCommand(cmd, FOLDER, isFile).allow, cmd.join(' ')).toBe(false);
  }
  expect(decideServiceCommand(['./run.sh'], FOLDER, isFile)).toEqual({ allow: true, value: [path.join(FOLDER, 'run.sh')] });
}

// ------------------------------------------------------------------ REQ-SVC-006

async function reqSvc006P1(): Promise<void> {
  const CMDS = ['node a.js', 'java -jar x.jar', 'npm run dev'];
  const record = fc.record({ id: fc.constantFrom('a', 'b', 'c'), pid: fc.integer({ min: 100, max: 110 }), commandLine: fc.constantFrom(...CMDS) });
  const live = fc.array(fc.tuple(fc.integer({ min: 100, max: 115 }), fc.constantFrom(...CMDS)), { maxLength: 8 });
  fc.assert(
    fc.property(fc.array(record, { maxLength: 5 }), live, fc.option(fc.constantFrom('a', 'b', 'c'), { nil: undefined }), (records, liveList, id) => {
      const map = new Map(liveList);
      const expected = records.filter((r) => (id === undefined || r.id === id) && map.has(r.pid) && map.get(r.pid) === r.commandLine).map((r) => r.pid);
      expect(decideStop(records, map, id)).toEqual(expected);
    }),
    { numRuns: 1500 },
  );
}

// ------------------------------------------------------------------ REQ-SVC-008

async function reqSvc008P1(): Promise<void> {
  fc.assert(
    fc.property(fc.oneof(fc.constant(undefined), fc.constant('20'), fc.constant(NaN), fc.double({ min: -10, max: 10000, noNaN: true }), fc.integer({ min: -10, max: 10000 })), (n) => {
      const expected = typeof n === 'number' && n >= 1 ? Math.min(2000, Math.floor(n)) : 100;
      expect(clampLogLines(n)).toBe(expected);
    }),
    { numRuns: 1000 },
  );
}

// ------------------------------------------------------------------ REQ-SVC-012

const matches = (patterns: string[], host: string): boolean =>
  patterns.some((p) => (p.startsWith('*.') ? host.endsWith(p.slice(1)) && host.length > p.length - 1 : host === p));

async function reqSvc012P1(): Promise<void> {
  const label = fc.stringMatching(/^[a-z]{1,5}$/);
  const name = fc.array(label, { minLength: 1, maxLength: 3 }).map((a) => a.join('.'));
  const host = fc.oneof(
    fc.constantFrom('localhost', '127.0.0.1', '[::1]', '169.254.169.254'),
    name,
    fc.tuple(name, fc.constantFrom('corp.example', 'uat.corp')).map(([a, b]) => `${a}.${b}`),
    // A name that ends with a suffix but not at a dot: "*.uat.corp" must not match "xuat.corp".
    fc.tuple(label, fc.constantFrom('uat.corp', 'corp.example')).map(([a, b]) => `${a}${b}`),
  );
  const pattern = fc.oneof(name, name.map((n) => `*.${n}`), fc.constantFrom('*.corp.example', 'uat.corp', '*.uat.corp', '*.corp', '169.254.169.254', '*.254', '*.169.254'));
  fc.assert(
    fc.property(fc.constantFrom('http', 'https', 'file', 'ftp'), host, fc.array(pattern, { maxLength: 3 }), fc.array(pattern, { maxLength: 2 }), (scheme, h, allowed, blocked) => {
      const url = `${scheme}://${h}/path`;
      const bare = h.replace(/^\[|\]$/g, '');
      const expected = ['http', 'https'].includes(scheme) && bare !== '169.254.169.254' && !matches(blocked, bare)
        && (['localhost', '127.0.0.1', '::1'].includes(bare) || matches(allowed, bare));
      expect(decideHttpTarget(url, { allowedHosts: allowed, blockedHosts: blocked }).allow).toBe(expected);
    }),
    { numRuns: 3000 },
  );
}

async function reqSvc012A2Rules(): Promise<void> {
  const none = { allowedHosts: [], blockedHosts: [] };
  for (const u of ['https://example.com/', 'http://169.254.169.254/', 'file:///etc/passwd', 'http://2852039166/']) {
    expect(decideHttpTarget(u, none).allow, u).toBe(false);
  }
  const uat = { allowedHosts: ['*.uat.example.corp'], blockedHosts: [] };
  expect(decideHttpTarget('https://api.uat.example.corp/x', uat).allow).toBe(true);
  expect(decideHttpTarget('https://uat.example.corp.evil.io/', uat).allow).toBe(false);
  expect(decideHttpTarget('http://127.1:8080/', none).allow).toBe(true);
  expect(decideHttpTarget('https://xuat.example.corp/', uat).allow).toBe(false);
  expect(decideHttpTarget('http://169.254.169.254/', { allowedHosts: ['169.254.169.254', '*.254'], blockedHosts: [] }).allow).toBe(false);
}

// ------------------------------------------------------------------ REQ-SVC-013

const HOSTS = ['localhost', '127.0.0.1', 'api.example.com'];
const proxyEntry = fc.tuple(fc.stringMatching(/^\/[a-z/]{0,5}$/), fc.constantFrom(...HOSTS), fc.integer({ min: 1000, max: 9999 }), fc.boolean(), fc.constantFrom('http', 'https'), fc.constantFrom("'", '"'))
  .map(([route, host, port, object, scheme, q]) => (object
    ? `    ${q}${route}${q}: { target: ${q}${scheme}://${host}:${port}${q}, changeOrigin: true },`
    : `    ${q}${route}${q}: ${q}${scheme}://${host}:${port}${q},`));
const unrelated = fc.constantFrom('  plugins: [react()],', '  // http://localhost:3000 is the old port', '  build: { outDir: "dist" },', '  server: { port: 5173 },');
const proxyText = fc.tuple(fc.array(proxyEntry, { maxLength: 5 }), fc.array(unrelated, { maxLength: 4 }))
  .map(([entries, others]) => ['export default {', ...others, '  server: { proxy: {', ...entries, '  } },', '}'].join('\n'));
const stripLocalPorts = (t: string): string => t.replace(/(['"]https?:\/\/(?:localhost|127\.0\.0\.1):)\d+/g, '$1');

async function reqSvc013P1(): Promise<void> {
  fc.assert(
    fc.property(proxyText, fc.integer({ min: 1000, max: 9999 }), (text, port) => {
      const out = alignProxyPorts(text, port).text;
      expect(stripLocalPorts(out)).toBe(stripLocalPorts(text));
      const before = findProxyTargets(text);
      const after = findProxyTargets(out);
      expect(after).toHaveLength(before.length);
      for (const t of after) if (t.local) expect(t.port).toBe(port);
      after.filter((t) => !t.local).forEach((t, i) => expect(t.target).toBe(before.filter((b) => !b.local)[i]!.target));
    }),
    { numRuns: 1500 },
  );
}

async function reqSvc013P2(): Promise<void> {
  fc.assert(
    fc.property(proxyText, fc.integer({ min: 1000, max: 9999 }), (text, port) => {
      const once = alignProxyPorts(text, port).text;
      expect(alignProxyPorts(once, port)).toEqual({ text: once, changed: [] });
    }),
    { numRuns: 1000 },
  );
}

// ------------------------------------------------------------------ REQ-SVC-014, REQ-SVC-015

async function reqSvc014P1(): Promise<void> {
  const ch = fc.constantFrom(...'aZ09_.-;&| /$()'.split(''));
  fc.assert(
    fc.property(fc.array(ch, { maxLength: 20 }).map((a) => a.join('')), (name) => {
      expect(isContainerName(name)).toBe(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name));
    }),
    { numRuns: 2000 },
  );
  for (const bad of ['--privileged', 'a;b', '']) expect(isContainerName(bad), bad).toBe(false);
}

async function reqSvc015P1(): Promise<void> {
  fc.assert(
    fc.property(fc.constantFrom('up', 'down', 'restart', 'status', 'build', 'push', 'rm', 'exec', ''), fc.constantFrom('compose.yaml', 'deploy/docker-compose.yml', '../x.yml', '/elsewhere/compose.yml'), (action, file) => {
      const inside = path.resolve(FOLDER, file).startsWith(FOLDER + '/');
      const d = decideComposeArgs(action, file, FOLDER);
      expect(d.allow).toBe(['up', 'down', 'restart', 'status'].includes(action) && inside);
      if (d.allow) {
        expect(d.value.some((a) => a === '-v' || a === '--volumes' || a === '--rmi')).toBe(false);
        if (action === 'up') expect(d.value).toContain('-d');
        expect(d.value.slice(0, 3)).toEqual(['compose', '-f', path.resolve(FOLDER, file)]);
      }
    }),
    { numRuns: 500 },
  );
}

// ------------------------------------------------------------------ REQ-SVC-016

async function reqSvc016P1(): Promise<void> {
  const file = fc.record({
    path: fc.tuple(fc.stringMatching(/^[a-z]{1,5}$/), fc.constantFrom('.js', '.mjs', '.cjs', '.css', '.png', '.map', '.html', '.JS')).map(([n, e]) => n + e),
    size: fc.integer({ min: 0, max: 2_000_000 }),
    gzip: fc.integer({ min: 0, max: 2_000_000 }),
  });
  fc.assert(
    fc.property(fc.array(file, { maxLength: 30 }), fc.integer({ min: 1, max: 1000 }), (files, budget) => {
      const kept = files.filter((f) => /\.(js|mjs|cjs|css)$/i.test(f.path));
      const r = rankBundleFiles(files, budget);
      expect(r.largest).toHaveLength(Math.min(10, kept.length));
      for (let i = 1; i < r.largest.length; i++) expect(r.largest[i]!.gzip).toBeLessThanOrEqual(r.largest[i - 1]!.gzip);
      const last = r.largest.at(-1);
      if (last) {
        const excluded = kept.length - r.largest.length;
        expect(kept.filter((f) => f.gzip > last.gzip).length).toBeLessThanOrEqual(r.largest.length);
        expect(excluded).toBeGreaterThanOrEqual(0);
      }
      for (const f of r.largest) expect(f.overBudget).toBe(f.gzip > budget * 1024);
      expect(r.totals).toEqual({ files: kept.length, size: kept.reduce((s, f) => s + f.size, 0), gzip: kept.reduce((s, f) => s + f.gzip, 0) });
    }),
    { numRuns: 1000 },
  );
}

// ------------------------------------------------------------------ REQ-SVC-017

const image = (w: number, h: number, bytes: number[]): Image => ({ width: w, height: h, data: Uint8Array.from(bytes.slice(0, w * h * 4)) });
const imageArb = (maxSide: number) => fc.tuple(fc.integer({ min: 1, max: maxSide }), fc.integer({ min: 1, max: maxSide })).chain(([w, h]) =>
  fc.array(fc.integer({ min: 0, max: 255 }), { minLength: w * h * 4, maxLength: w * h * 4 }).map((b) => image(w, h, b)));

/** The image as the colour type stores it, read back as RGBA. */
function asColourType(img: Image, ct: 0 | 2 | 6): Uint8Array {
  const out = Uint8Array.from(img.data);
  for (let i = 0; i < out.length; i += 4) {
    if (ct === 0) { out[i + 1] = out[i]!; out[i + 2] = out[i]!; out[i + 3] = 255; }
    if (ct === 2) out[i + 3] = 255;
  }
  return out;
}

/**
 * A reference PNG encoder written from the PNG specification, independent of
 * src/services/png.ts, so a filter bug shared by its encoder and decoder
 * cannot cancel out in the round trip.
 */
function referencePng(img: Image, colourType: 0 | 2 | 6, filters: readonly number[]): Buffer {
  const ch = colourType === 6 ? 4 : colourType === 2 ? 3 : 1;
  const rows: number[][] = [];
  for (let y = 0; y < img.height; y++) {
    const row: number[] = [];
    for (let x = 0; x < img.width; x++) {
      const o = (y * img.width + x) * 4;
      row.push(...Array.from(img.data.subarray(o, o + ch)));
    }
    rows.push(row);
  }
  const predictor = (f: number, a: number, b: number, c: number): number => {
    if (f === 1) return a;
    if (f === 2) return b;
    if (f === 3) return Math.floor((a + b) / 2);
    if (f === 4) {
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      if (pa <= pb && pa <= pc) return a;
      if (pb <= pc) return b;
      return c;
    }
    return 0;
  };
  const raw: number[] = [];
  rows.forEach((row, y) => {
    const f = filters[y]!;
    raw.push(f);
    row.forEach((v, x) => {
      const a = x >= ch ? row[x - ch]! : 0;
      const b = y > 0 ? rows[y - 1]![x]! : 0;
      const c = x >= ch && y > 0 ? rows[y - 1]![x - ch]! : 0;
      raw.push((v - predictor(f, a, b, c) + 256) % 256);
    });
  });
  const chunk = (type: string, body: Buffer): Buffer => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(typed) >>> 0);
    return Buffer.concat([len, typed, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0); ihdr.writeUInt32BE(img.height, 4); ihdr[8] = 8; ihdr[9] = colourType;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from(raw))), chunk('IEND', Buffer.alloc(0))]);
}

async function reqSvc017P1(): Promise<void> {
  fc.assert(
    fc.property(imageArb(16).chain((img) => fc.tuple(fc.constant(img), fc.array(fc.integer({ min: 0, max: 4 }), { minLength: img.height, maxLength: img.height }), fc.constantFrom<0 | 2 | 6>(0, 2, 6))),
      ([img, filters, ct]) => {
        const back = decodePng(referencePng(img, ct, filters));
        expect([back.width, back.height]).toEqual([img.width, img.height]);
        expect(Buffer.from(back.data).equals(Buffer.from(asColourType(img, ct)))).toBe(true);
      }),
    { numRuns: 500 },
  );
  fc.assert(
    fc.property(imageArb(16).chain((img) => fc.tuple(fc.constant(img), fc.array(fc.integer({ min: 0, max: 4 }), { minLength: img.height, maxLength: img.height }), fc.constantFrom<0 | 2 | 6>(0, 2, 6))),
      ([img, filters, ct]) => {
        const back = decodePng(encodePng(img, { colourType: ct, filters }));
        expect([back.width, back.height]).toEqual([img.width, img.height]);
        expect(Buffer.from(back.data).equals(Buffer.from(asColourType(img, ct)))).toBe(true);
      }),
    { numRuns: 500 },
  );
}

async function reqSvc017P2(): Promise<void> {
  const pair = imageArb(12).chain((a) => fc.tuple(
    fc.constant(a),
    fc.array(fc.tuple(fc.nat(a.width * a.height - 1), fc.nat(3), fc.integer({ min: 0, max: 255 })), { maxLength: 20 }),
  ).map(([img, changes]) => {
    const b = { ...img, data: Uint8Array.from(img.data) };
    for (const [px, ch, v] of changes) b.data[px * 4 + ch] = v;
    return [img, b] as const;
  }));
  fc.assert(
    fc.property(pair, fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), ([a, b], t1, t2) => {
      const [lo, hi] = t1 <= t2 ? [t1, t2] : [t2, t1];
      expect(comparePixels(a, b, lo)).toBe(comparePixels(b, a, lo));
      expect(comparePixels(a, a, lo)).toBe(0);
      expect(comparePixels(a, b, hi)).toBeLessThanOrEqual(comparePixels(a, b, lo));
    }),
    { numRuns: 800 },
  );
}

describe('service rules (SVC-DOC)', () => {
  it('REQ-SVC-002.P1: detection ignores listing order, gives unique ids and stays within two levels', reqSvc002P1);
  it('REQ-SVC-002.A1: a Spring Boot backend and a Vite frontend are found', reqSvc002A1);
  it('REQ-SVC-002.A2: only the application module of a Maven build is a service', reqSvc002A2);
  it('REQ-SVC-002.A3: every supported kind is detected', reqSvc002A3);
  it('REQ-SVC-002.A4: libraries, deep folders and node_modules are not services', reqSvc002A4);
  it('REQ-SVC-003.P1: the configured port is read exactly when it is valid', reqSvc003P1);
  it('REQ-SVC-003.A1: Spring Boot runs its wrapper on the configured port', reqSvc003A1);
  it('REQ-SVC-003.A2: FastAPI runs uvicorn with the project virtual environment', reqSvc003A2);
  it('REQ-SVC-003.A3: an invalid configured port falls back to the default', reqSvc003A3);
  it('REQ-SVC-003.A4: an overridden port reaches the start command', reqSvc003A4Plan);
  it('REQ-SVC-004.P1: the start order respects dependencies and refuses loops and unknown ids', reqSvc004P1);
  it('REQ-SVC-004.A3: loops and unknown dependencies are refused naming the ids', reqSvc004A3);
  it('REQ-SVC-004.A4: invalid declared services are left out with a warning', reqSvc004A4Rules);
  it('REQ-SVC-005.P1: an agent command runs only a runtime or a project file, without inline code or publishing', reqSvc005P1);
  it('REQ-SVC-005.A2: shells, inline code, publishing and outside paths are refused', reqSvc005A2Rules);
  it('REQ-SVC-006.P1: only recorded processes still running their command are stopped', reqSvc006P1);
  it('REQ-SVC-008.P1: log lines are clamped to 1..2000, default 100', reqSvc008P1);
  it('REQ-SVC-012.P1: a URL is allowed exactly for loopback or allowed hosts, never blocked or metadata', reqSvc012P1);
  it('REQ-SVC-012.A2: outside hosts, metadata and file URLs are refused; allowed patterns match by suffix', reqSvc012A2Rules);
  it('REQ-SVC-013.P1: aligning changes only localhost port digits', reqSvc013P1);
  it('REQ-SVC-013.P2: aligning twice changes nothing more', reqSvc013P2);
  it('REQ-SVC-014.P1: container names are accepted exactly when well formed', reqSvc014P1);
  it('REQ-SVC-015.P1: compose runs only the four actions on a file inside the folder', reqSvc015P1);
  it('REQ-SVC-016.P1: the ten largest files by compressed size, with budget flags', reqSvc016P1);
  it('REQ-SVC-017.P1: decoding an encoded PNG gives back the pixels for every filter', reqSvc017P1);
  it('REQ-SVC-017.P2: comparing is symmetric, self-identical and monotonic in tolerance', reqSvc017P2);
});
