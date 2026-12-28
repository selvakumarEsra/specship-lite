/**
 * Find the runnable services in a project and how to start each one
 * (SVC-DOC, REQ-SVC-002, REQ-SVC-003).
 *
 * The detector reads the project through a small `TreeView`, so it is pure for
 * a given tree: the real file system in the tools, an in-memory tree in the
 * tests. It looks at the project folder and up to two levels below it,
 * skipping dependency, build-output and tool folders, and decides each
 * folder's kind from its files, in the order of the table in REQ-SVC-002.
 */

import * as fs from 'fs';
import * as path from 'path';

export interface TreeEntry { name: string; dir: boolean }

/** A read-only view of a project, by POSIX paths relative to its root ('' is the root). */
export interface TreeView {
  /** The entries of a folder, or null when it is not a folder. */
  list(rel: string): TreeEntry[] | null;
  /** A file's text, or null when it is missing or not a file. */
  read(rel: string): string | null;
}

const MAX_READ = 1024 * 1024;

/** The real file system under `root`. Symlinked folders are not entered. */
export function fsTree(root: string): TreeView {
  const abs = (rel: string): string => path.join(root, ...rel.split('/').filter(Boolean));
  return {
    list(rel) {
      try {
        return fs.readdirSync(abs(rel), { withFileTypes: true }).map((d) => ({ name: d.name, dir: d.isDirectory() }));
      } catch {
        return null;
      }
    },
    read(rel) {
      try {
        const file = abs(rel);
        const st = fs.statSync(file);
        if (!st.isFile() || st.size > MAX_READ) return null;
        return fs.readFileSync(file, 'utf-8');
      } catch {
        return null;
      }
    },
  };
}

export const SKIPPED_FOLDERS: readonly string[] = Object.freeze([
  'node_modules', '.git', 'target', 'build', 'dist', 'out', 'vendor', '.venv', 'venv',
  '__pycache__', '.gradle', '.idea', 'bin', 'obj', '.specship',
]);

export const MAX_DEPTH = 2;

export type ServiceKind =
  | 'spring-boot-maven' | 'quarkus-maven' | 'spring-boot-gradle' | 'quarkus-gradle'
  | 'go' | 'rust' | 'django' | 'fastapi' | 'flask' | 'aspnet' | 'node'
  | 'angular' | 'next' | 'vite' | 'cra';

export const FRONTEND_KINDS: readonly ServiceKind[] = Object.freeze(['angular', 'next', 'vite', 'cra'] as ServiceKind[]);

export interface DetectedService {
  id: string;
  kind: ServiceKind;
  role: 'backend' | 'frontend';
  /** POSIX path relative to the detection root; '' is the root itself. */
  folder: string;
}

const join = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);
const stripXmlComments = (s: string): string => s.replace(/<!--[\s\S]*?-->/g, '');

function packageJson(tree: TreeView, folder: string): Record<string, unknown> | null {
  const raw = tree.read(join(folder, 'package.json'));
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function dependencyNames(pkg: Record<string, unknown> | null): Set<string> {
  const out = new Set<string>();
  for (const key of ['dependencies', 'devDependencies']) {
    const deps = pkg?.[key];
    if (deps && typeof deps === 'object' && !Array.isArray(deps)) for (const n of Object.keys(deps)) out.add(n);
  }
  return out;
}

const NODE_SERVER_DEPS = ['express', '@nestjs/core', 'koa', 'fastify', '@hapi/hapi'];
const NODE_FRONTEND_DEPS = ['react', 'vue', '@angular/core', 'svelte', 'next'];
const RUST_WEB_DEPS = ['actix-web', 'axum', 'rocket', 'warp', 'poem'];
const CONFIG_EXTS = ['ts', 'js', 'mjs', 'mts', 'cjs', 'cts'];
export const PYTHON_ENTRY_FILES: readonly string[] = Object.freeze(['main.py', 'app.py', 'api.py', 'server.py', 'wsgi.py', 'src/main.py', 'app/main.py']);

/** A Spring Boot or Quarkus plugin applied (not just declared with `apply false`). */
function gradlePlugin(text: string, id: string): boolean {
  const lines = text.split('\n').filter((l) => l.includes(id));
  return lines.some((l) => !/apply\s*\(?\s*false/.test(l));
}

/** The Python dependency files' text, lower-cased. */
function pythonDeps(tree: TreeView, folder: string): string {
  return ['pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.py']
    .map((f) => tree.read(join(folder, f)) ?? '').join('\n').toLowerCase();
}

/** The entry file creating a `FastAPI(` or `Flask(` app, and the app's variable. */
export function pythonEntry(tree: TreeView, folder: string, factory: 'FastAPI' | 'Flask'): { file: string; app: string } | null {
  const re = new RegExp(`^\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*(?::[^=]*)?=\\s*${factory}\\(`, 'm');
  for (const file of PYTHON_ENTRY_FILES) {
    const m = re.exec(tree.read(join(folder, file)) ?? '');
    if (m) return { file, app: m[1]! };
  }
  return null;
}

/** The Go `main` package: '.' or './cmd/<name>'. */
export function goMainPackage(tree: TreeView, folder: string): { pkg: string; file: string } | null {
  const isMain = (rel: string): string | null => {
    for (const e of (tree.list(rel) ?? []).filter((x) => !x.dir && x.name.endsWith('.go') && !x.name.endsWith('_test.go')).sort(byName)) {
      if (/^\s*package\s+main\b/m.test(tree.read(join(rel, e.name)) ?? '')) return join(rel, e.name);
    }
    return null;
  };
  const here = isMain(folder);
  if (here) return { pkg: '.', file: here };
  const cmd = join(folder, 'cmd');
  for (const e of (tree.list(cmd) ?? []).filter((x) => x.dir).sort(byName)) {
    const f = isMain(join(cmd, e.name));
    if (f) return { pkg: `./cmd/${e.name}`, file: f };
  }
  return null;
}

const byName = (a: TreeEntry, b: TreeEntry): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The kind of service a folder holds, in table order, or null. */
export function folderKind(tree: TreeView, folder: string, entries: TreeEntry[]): ServiceKind | null {
  const files = new Set(entries.filter((e) => !e.dir).map((e) => e.name));
  const pom = files.has('pom.xml') ? stripXmlComments(tree.read(join(folder, 'pom.xml')) ?? '') : '';
  const isAggregator = /<modules>/.test(pom) || /<packaging>\s*pom\s*<\/packaging>/.test(pom);
  if (pom && !isAggregator && pom.includes('spring-boot-maven-plugin')) return 'spring-boot-maven';
  if (pom && !isAggregator && pom.includes('quarkus-maven-plugin')) return 'quarkus-maven';
  const gradleFile = files.has('build.gradle.kts') ? 'build.gradle.kts' : files.has('build.gradle') ? 'build.gradle' : null;
  if (gradleFile) {
    const g = tree.read(join(folder, gradleFile)) ?? '';
    if (gradlePlugin(g, 'org.springframework.boot')) return 'spring-boot-gradle';
    if (gradlePlugin(g, 'io.quarkus')) return 'quarkus-gradle';
  }
  if (files.has('go.mod') && goMainPackage(tree, folder)) return 'go';
  if (files.has('Cargo.toml')) {
    const cargo = tree.read(join(folder, 'Cargo.toml')) ?? '';
    const hasBin = /^\s*\[\[bin\]\]/m.test(cargo) || tree.read(join(folder, 'src/main.rs')) !== null;
    if (hasBin && RUST_WEB_DEPS.some((d) => new RegExp(`^\\s*${d.replace('-', '[-_]')}\\s*=`, 'm').test(cargo))) return 'rust';
  }
  if (files.has('manage.py')) return 'django';
  const py = pythonDeps(tree, folder);
  if (/\bfastapi\b/.test(py) && pythonEntry(tree, folder, 'FastAPI')) return 'fastapi';
  if (/\bflask\b/.test(py) && pythonEntry(tree, folder, 'Flask')) return 'flask';
  for (const f of [...files].filter((n) => n.endsWith('.csproj')).sort()) {
    if (/Sdk\s*=\s*"Microsoft\.NET\.Sdk\.Web"/.test(tree.read(join(folder, f)) ?? '')) return 'aspnet';
  }
  const pkg = files.has('package.json') ? packageJson(tree, folder) : null;
  const deps = dependencyNames(pkg);
  if (pkg && NODE_SERVER_DEPS.some((d) => deps.has(d)) && !NODE_FRONTEND_DEPS.some((d) => deps.has(d))) return 'node';
  if (files.has('angular.json')) return 'angular';
  if (CONFIG_EXTS.some((e) => files.has(`next.config.${e}`)) || deps.has('next')) return 'next';
  if (CONFIG_EXTS.some((e) => files.has(`vite.config.${e}`))) return 'vite';
  if (deps.has('react-scripts')) return 'cra';
  return null;
}

/** Every service in the tree (REQ-SVC-002), sorted by folder; ids are unique. */
export function detectServices(tree: TreeView): DetectedService[] {
  const found: Omit<DetectedService, 'id'>[] = [];
  const visit = (folder: string, depth: number): void => {
    const entries = tree.list(folder);
    if (entries === null) return;
    const kind = folderKind(tree, folder, entries);
    if (kind) found.push({ kind, role: FRONTEND_KINDS.includes(kind) ? 'frontend' : 'backend', folder });
    if (depth >= MAX_DEPTH) return;
    for (const e of entries.filter((x) => x.dir && !SKIPPED_FOLDERS.includes(x.name)).sort(byName)) {
      visit(join(folder, e.name), depth + 1);
    }
  };
  visit('', 0);
  found.sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));
  const baseId = (f: string): string => (f === '' ? 'app' : f.replace(/\//g, '-'));
  const counts = new Map<string, number>();
  for (const s of found) counts.set(baseId(s.folder), (counts.get(baseId(s.folder)) ?? 0) + 1);
  const ids = new Set<string>();
  return found.map((s) => {
    let id = (counts.get(baseId(s.folder)) ?? 0) > 1 ? `${baseId(s.folder)}-${s.kind}` : baseId(s.folder);
    for (let n = 2; ids.has(id); n++) id = `${baseId(s.folder)}-${s.kind}-${n}`;
    ids.add(id);
    return { ...s, id };
  });
}

// ---------------------------------------------------------------- REQ-SVC-003

export type PortFormat = 'properties' | 'yaml' | 'vite';

const validPort = (v: string): number | null => {
  const t = v.trim().replace(/^["']|["']$/g, '');
  if (!/^\d{1,5}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= 65535 ? n : null;
};

/**
 * The port a config file sets for `key` (e.g. `server.port`), or `fallback`
 * when it sets none or an invalid one (REQ-SVC-003.P1).
 */
export function readConfiguredPort(format: PortFormat, key: string, text: string, fallback: number): number {
  if (format === 'properties') {
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([^#!\s=:]+)\s*[=:]\s*(.*)$/.exec(line);
      if (m && m[1] === key) return validPort(m[2]!) ?? fallback;
    }
    return fallback;
  }
  if (format === 'yaml') {
    const stack: { indent: number; key: string }[] = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\s+#.*$/, '');
      const m = /^(\s*)([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
      if (!m || line.trimStart().startsWith('#') || line.trimStart().startsWith('-')) continue;
      const indent = m[1]!.length;
      while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
      const full = [...stack.map((s) => s.key), m[2]!].join('.');
      const value = m[3]!.trim();
      if (value === '') {
        stack.push({ indent, key: m[2]! });
        continue;
      }
      if (full === key) return validPort(value) ?? fallback;
    }
    return fallback;
  }
  // vite: `port: N` inside the `server` block.
  const at = text.search(/\bserver\s*:\s*\{/);
  if (at === -1) return fallback;
  let depth = 0;
  let end = text.length;
  for (let i = text.indexOf('{', at); i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) { end = i; break; }
  }
  const block = text.slice(at, end);
  // Only the server block's own `port`, not one inside a nested object such as `proxy` or `hmr`.
  let level = 0;
  for (let i = block.indexOf('{') + 1; i < block.length; i++) {
    const ch = block[i];
    if (ch === '{') level++;
    else if (ch === '}') level--;
    else if (level === 0) {
      const m = /^\bport\s*:\s*([^,\n}]+)/.exec(block.slice(i));
      if (m && (i === 0 || /[\s,{]/.test(block[i - 1]!))) return validPort(m[1]!) ?? fallback;
    }
  }
  return fallback;
}

export interface ServicePlan {
  id: string;
  kind: ServiceKind | 'custom';
  role: 'backend' | 'frontend';
  /** Absolute folder the service runs in. */
  folder: string;
  /** The program: a name looked up on PATH, or an absolute path. */
  command: string;
  args: string[];
  port: number;
  health: string;
  env: Record<string, string>;
  dependsOn: string[];
  startTimeoutMs?: number;
  /** Set when the service cannot start as planned, e.g. dependencies not installed. */
  problem?: string;
  source: 'detected' | 'declared' | 'detected+declared' | 'agent';
}

export interface PlanOptions {
  platform?: NodeJS.Platform;
  /** The project root, the highest folder searched for wrappers and node_modules. */
  root: string;
  port?: number;
}

/** The first of `names` found in `folder` or a parent up to `root`, as an absolute path. */
function findUp(folder: string, root: string, names: string[], exists: (p: string) => boolean): string | null {
  let dir = folder;
  for (;;) {
    for (const n of names) if (exists(path.join(dir, n))) return path.join(dir, n);
    if (path.resolve(dir) === path.resolve(root) || path.dirname(dir) === dir) return null;
    dir = path.dirname(dir);
  }
}

const fileExists = (p: string): boolean => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/** A Node package's bin file, found in node_modules from `folder` up to `root`. */
export function nodeBin(folder: string, root: string, pkg: string, bin: string): string | null {
  let dir = folder;
  for (;;) {
    const manifest = path.join(dir, 'node_modules', pkg, 'package.json');
    if (fileExists(manifest)) {
      try {
        const m = JSON.parse(fs.readFileSync(manifest, 'utf-8'));
        const rel = typeof m.bin === 'string' ? m.bin : m.bin?.[bin];
        if (typeof rel === 'string') return path.join(dir, 'node_modules', pkg, rel);
      } catch { /* unreadable manifest */ }
    }
    if (path.resolve(dir) === path.resolve(root) || path.dirname(dir) === dir) return null;
    dir = path.dirname(dir);
  }
}

/** The project's Python: its virtual environment, else python3 (python on Windows). */
function pythonCommand(folder: string, win: boolean): string {
  for (const venv of ['.venv', 'venv']) {
    const p = win ? path.join(folder, venv, 'Scripts', 'python.exe') : path.join(folder, venv, 'bin', 'python');
    if (fileExists(p)) return p;
  }
  return win ? 'python' : 'python3';
}

/** Spring and Quarkus read their port from these files under src/main/resources. */
function jvmPort(tree: TreeView, folder: string, key: string): number {
  const res = join(folder, 'src/main/resources');
  for (const [file, format] of [['application.properties', 'properties'], ['application.yml', 'yaml'], ['application.yaml', 'yaml']] as const) {
    const text = tree.read(join(res, file));
    if (text === null) continue;
    const p = readConfiguredPort(format, key, text, -1);
    if (p !== -1) return p;
  }
  return 8080;
}

/** A literal listen port in source text (Go `":8081"`, Rust `"0.0.0.0:3001"` or `([0,0,0,0], 3001)`). */
function literalPort(text: string | null, fallback: number): number {
  if (!text) return fallback;
  const m = /"[^"\n]*:(\d{2,5})"/.exec(text) ?? /\]\s*,\s*(\d{2,5})\s*\)/.exec(text);
  return (m && validPort(m[1]!)) ?? fallback;
}

/** How to start a detected service (REQ-SVC-003). */
export function planService(tree: TreeView, svc: DetectedService, detectRoot: string, opts: PlanOptions): ServicePlan {
  const win = (opts.platform ?? process.platform) === 'win32';
  const folder = path.join(detectRoot, ...svc.folder.split('/').filter(Boolean));
  const base = { id: svc.id, kind: svc.kind, role: svc.role, folder, env: {} as Record<string, string>, dependsOn: [] as string[], source: 'detected' as const };
  const exists = (p: string): boolean => fileExists(p);
  const portOr = (configured: number): number => opts.port ?? configured;

  switch (svc.kind) {
    case 'spring-boot-maven':
    case 'quarkus-maven': {
      const wrapper = findUp(folder, opts.root, [win ? 'mvnw.cmd' : 'mvnw'], exists);
      const spring = svc.kind === 'spring-boot-maven';
      const port = portOr(jvmPort(tree, svc.folder, spring ? 'server.port' : 'quarkus.http.port'));
      const args = spring
        ? ['-B', 'spring-boot:run', `-Dspring-boot.run.arguments=--server.port=${port}`]
        : ['-B', 'quarkus:dev', `-Dquarkus.http.port=${port}`, '-Dquarkus.console.enabled=false'];
      return { ...base, command: wrapper ?? 'mvn', args, port, health: spring ? '/actuator/health' : '/q/health' };
    }
    case 'spring-boot-gradle':
    case 'quarkus-gradle': {
      const wrapper = findUp(folder, opts.root, [win ? 'gradlew.bat' : 'gradlew'], exists);
      const spring = svc.kind === 'spring-boot-gradle';
      const port = portOr(jvmPort(tree, svc.folder, spring ? 'server.port' : 'quarkus.http.port'));
      const args = spring
        ? ['bootRun', `--args=--server.port=${port}`, '--console=plain']
        : ['quarkusDev', `-Dquarkus.http.port=${port}`, '-Dquarkus.console.enabled=false', '--console=plain'];
      return { ...base, command: wrapper ?? 'gradle', args, port, health: spring ? '/actuator/health' : '/q/health' };
    }
    case 'go': {
      const main = goMainPackage(tree, svc.folder)!;
      const port = portOr(literalPort(tree.read(main.file), 8080));
      return { ...base, command: 'go', args: ['run', main.pkg], port, health: '/health', env: { PORT: String(port) } };
    }
    case 'rust': {
      const port = portOr(literalPort(tree.read(join(svc.folder, 'src/main.rs')), 8080));
      return { ...base, command: 'cargo', args: ['run'], port, health: '/health', env: { PORT: String(port) } };
    }
    case 'django': {
      const port = portOr(8000);
      return { ...base, command: pythonCommand(folder, win), args: ['manage.py', 'runserver', `127.0.0.1:${port}`, '--noreload'], port, health: '/' };
    }
    case 'fastapi': {
      const entry = pythonEntry(tree, svc.folder, 'FastAPI')!;
      const port = portOr(8000);
      const mod = entry.file.replace(/\.py$/, '').replace(/\//g, '.');
      return { ...base, command: pythonCommand(folder, win), args: ['-m', 'uvicorn', `${mod}:${entry.app}`, '--host', '127.0.0.1', '--port', String(port)], port, health: '/docs' };
    }
    case 'flask': {
      const entry = pythonEntry(tree, svc.folder, 'Flask')!;
      const port = portOr(5000);
      return { ...base, command: pythonCommand(folder, win), args: ['-m', 'flask', '--app', entry.file, 'run', '--host', '127.0.0.1', '--port', String(port)], port, health: '/' };
    }
    case 'aspnet': {
      const csproj = (tree.list(svc.folder) ?? []).filter((e) => !e.dir && e.name.endsWith('.csproj')).map((e) => e.name).sort()
        .find((f) => /Microsoft\.NET\.Sdk\.Web/.test(tree.read(join(svc.folder, f)) ?? ''))!;
      const launch = tree.read(join(svc.folder, 'Properties/launchSettings.json')) ?? '';
      const m = /"applicationUrl"\s*:\s*"[^"]*?http:\/\/(?:localhost|127\.0\.0\.1|\*|\+|0\.0\.0\.0):(\d+)/.exec(launch);
      const port = portOr((m && validPort(m[1]!)) ?? 5000);
      return { ...base, command: 'dotnet', args: ['run', '--project', csproj, '--urls', `http://127.0.0.1:${port}`], port, health: '/health' };
    }
    case 'node': {
      const pkg = packageJson(tree, svc.folder) ?? {};
      const scripts = (pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}) as Record<string, unknown>;
      const port = portOr(3000);
      const script = ['start:dev', 'dev', 'start'].find((s) => typeof scripts[s] === 'string');
      const env = { PORT: String(port) };
      if (script) return { ...base, command: 'npm', args: ['run', script], port, health: '/health', env };
      const main = typeof pkg.main === 'string' ? pkg.main : 'index.js';
      return { ...base, command: process.execPath, args: [main], port, health: '/health', env };
    }
    default: {
      // Frontends run their own tool with node, so no .cmd file is needed on Windows.
      const pkgs: Record<string, [string, string]> = { angular: ['@angular/cli', 'ng'], next: ['next', 'next'], vite: ['vite', 'vite'], cra: ['react-scripts', 'react-scripts'] };
      const [pkgName, binName] = pkgs[svc.kind]!;
      const bin = nodeBin(folder, opts.root, pkgName, binName);
      let port: number;
      let args: string[];
      const env: Record<string, string> = {};
      if (svc.kind === 'angular') {
        port = portOr(angularPort(tree.read(join(svc.folder, 'angular.json'))));
        args = ['serve', '--port', String(port), '--host', '127.0.0.1'];
      } else if (svc.kind === 'next') {
        port = portOr(3000);
        args = ['dev', '-p', String(port), '-H', '127.0.0.1'];
      } else if (svc.kind === 'vite') {
        const cfg = CONFIG_EXTS.map((e) => tree.read(join(svc.folder, `vite.config.${e}`))).find((t) => t !== null) ?? '';
        port = portOr(readConfiguredPort('vite', 'server.port', cfg, 5173));
        args = ['--port', String(port), '--strictPort', '--host', '127.0.0.1'];
      } else {
        port = portOr(3000);
        args = ['start'];
        Object.assign(env, { PORT: String(port), HOST: '127.0.0.1' });
      }
      const plan: ServicePlan = { ...base, command: process.execPath, args: [bin ?? `${pkgName}-not-installed`, ...args], port, health: '/', env };
      if (!bin) plan.problem = `${pkgName} is not installed in ${folder}; install the dependencies first (npm install).`;
      return plan;
    }
  }
}

function angularPort(json: string | null): number {
  const m = json ? /"serve"\s*:\s*\{[\s\S]*?"port"\s*:\s*(\d+)/.exec(json) : null;
  return (m && validPort(m[1]!)) ?? 4200;
}
