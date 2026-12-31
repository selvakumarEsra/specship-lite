/**
 * What the god build tools may do (BUILD-DOC). Every decision here is pure
 * or reads only the files it names, so each rule can be tested on its own.
 *
 * - Scope (REQ-BUILD-001): the project, its worktrees, or a folder inside one.
 * - Windows `cmd.exe` arguments (REQ-BUILD-002): a safe character set only.
 * - node (REQ-BUILD-004), npx (REQ-BUILD-005), npm scripts (REQ-BUILD-006,
 *   REQ-BUILD-016), Maven (REQ-BUILD-009): refuse code given on the command
 *   line, servers, watchers, publishing, cache purges and interactive goals.
 * - Registry and dependency queries (REQ-BUILD-010..012): valid names,
 *   bounded output, no credentials.
 * - Time limits (REQ-BUILD-014) from the `build` section of
 *   `specship.config.json`, a guard file the agent cannot edit.
 */

import * as fs from 'fs';
import * as path from 'path';
import { projectRepos } from '../git/policy';

export type Decision<T = string[]> = { allow: true; value: T } | { allow: false; reason: string };

const allow = <T>(value: T): Decision<T> => ({ allow: true, value });
const refuse = <T = string[]>(reason: string): Decision<T> => ({ allow: false, reason: `Refused: ${reason}` });

const isWindows = process.platform === 'win32';
const samePath = (a: string, b: string): boolean => (isWindows ? a.toLowerCase() === b.toLowerCase() : a === b);

/** True when `child` is `parent` or lies inside it, by whole path segments. */
export function isInside(child: string, parent: string): boolean {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  if (samePath(c, p)) return true;
  const rel = path.relative(p, c);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// ---------------------------------------------------------------- REQ-BUILD-001

export type PathScope = { ok: true; path: string } | { ok: false; path: string; reason: string };

/**
 * Pure decision (REQ-BUILD-001.P1): `candidate` (absolute, or relative to the
 * first root; absent means the first root) is accepted when it is one of
 * `roots` or lies inside one. Callers pass paths with symlinks resolved.
 */
export function resolveBuildPath(candidate: string | undefined, roots: readonly string[]): PathScope {
  const base = roots[0]!;
  const resolved = candidate === undefined || candidate.trim() === '' ? path.resolve(base) : path.resolve(base, candidate.trim());
  if (roots.some((r) => isInside(resolved, r))) return { ok: true, path: resolved };
  return {
    ok: false,
    path: resolved,
    reason: `${resolved} is outside this project and its worktrees; the build tools act only there.`,
  };
}

const real = (p: string): string | null => {
  try { return fs.realpathSync.native(p); } catch { return null; }
};

/** Resolve a tool's `projectPath` against the served project (REQ-BUILD-001). */
export async function scopeBuildPath(projectRoot: string, projectPath: unknown): Promise<PathScope> {
  if (projectPath !== undefined && projectPath !== null && typeof projectPath !== 'string') {
    return { ok: false, path: String(projectPath), reason: 'projectPath must be a string.' };
  }
  const repos = await projectRepos(projectRoot);
  const root = repos?.root ?? real(projectRoot) ?? path.resolve(projectRoot);
  const roots = [root, ...(repos?.worktrees ?? []).filter((w) => !samePath(w, root))];
  const typed = typeof projectPath === 'string' && projectPath.trim() !== '' ? path.resolve(root, projectPath.trim()) : root;
  const resolved = real(typed);
  if (resolved === null) return { ok: false, path: typed, reason: `${typed} does not exist.` };
  if (!fs.statSync(resolved).isDirectory()) return { ok: false, path: resolved, reason: `${resolved} is not a folder.` };
  return resolveBuildPath(resolved, roots);
}

// ---------------------------------------------------------------- REQ-BUILD-002

const CMD_SAFE = /^[A-Za-z0-9._:=,/@+#*-]*$/;

/** Every argument may be handed to `cmd.exe` without being read as syntax. */
export function cmdSafeArgs(args: readonly string[]): boolean {
  return args.every((a) => CMD_SAFE.test(a));
}

// ---------------------------------------------------------------- REQ-BUILD-004

export const NODE_ALLOWED_OPTIONS: readonly string[] = Object.freeze([
  '--check', '-c', '--test', '--enable-source-maps', '--no-warnings', '--trace-warnings', '--trace-uncaught',
]);

const isFileOnDisk = (p: string): boolean => {
  try { return fs.statSync(p).isFile(); } catch { return false; }
};

/**
 * `args` for `node`: listed options, then a script file inside `folder`, then
 * the script's own arguments. Anything else before the file is refused.
 */
/**
 * A script the run may start (REQ-BUILD-004.A5). Outside a build the guard
 * refuses the agent's edits to source files, so a script in a place the agent
 * may write right now (`specs/`, for one) is one it can have made to run code
 * it could not otherwise write. `agentMayWrite` is the guard's answer for the
 * script's path; it is not asked while the requirement is being built.
 */
export function decideNodeScript(args: readonly string[], building: boolean, agentMayWrite: (script: string) => boolean): Decision<true> {
  if (building) return allow(true);
  const script = args.find((a) => !a.startsWith('-'));
  if (script === undefined || !agentMayWrite(script)) return allow(true);
  return refuse(
    `the script ${script} is in a place the agent may write without an approved spec, so it is not run from there. ` +
      'A program belongs with the project\'s source, which is written inside /specship:build; ask the developer to run this one.',
  );
}

export function decideNodeArgs(args: unknown, folder: string, isFile: (p: string) => boolean = isFileOnDisk): Decision {
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) return refuse('args must be a list of strings.');
  const list = args as string[];
  const at = list.findIndex((a) => !a.startsWith('-'));
  const before = at === -1 ? list : list.slice(0, at);
  const bad = before.find((a) => !NODE_ALLOWED_OPTIONS.includes(a));
  if (bad) return refuse(`"${bad}" is not allowed before the script; only ${NODE_ALLOWED_OPTIONS.join(', ')} are.`);
  if (at === -1) return refuse('args must name a script file; running node without one opens the REPL.');
  const script = list[at]!;
  const file = path.resolve(folder, script);
  if (!isInside(file, folder)) return refuse(`the script ${script} is outside ${folder}.`);
  if (!isFile(file)) return refuse(`the script ${script} does not exist in ${folder}.`);
  return allow([...list]);
}

// ---------------------------------------------------------------- REQ-BUILD-005

export const NPX_REFUSED_BINARIES: readonly string[] = Object.freeze(['nodemon', 'http-server', 'live-server', 'serve']);
/** Binaries that start a dev server when run with no subcommand. */
export const NPX_BARE_SERVERS: readonly string[] = Object.freeze(['vite', 'next', 'nuxt', 'astro', 'webpack-dev-server']);
/** Subcommands that start a server or a watcher. */
export const SERVER_WORDS: readonly string[] = Object.freeze(['dev', 'serve', 'start', 'preview', 'watch']);

const WATCH_FLAGS = new Set(['--watch', '-w']);

/**
 * Options that hand a binary code to put into a file it writes
 * (REQ-BUILD-005.A4): esbuild's `--banner`, `--footer` and `--inject`. Matched
 * as the option itself or with a `:` or `=` suffix.
 */
export const NPX_CODE_OPTIONS: readonly string[] = Object.freeze(['--banner', '--footer', '--inject']);
/** Binaries that run a script as node does; their evaluate and preload options run code from the command line. */
export const NPX_NODE_RUNNERS: readonly string[] = Object.freeze(['tsx', 'ts-node', 'ts-node-esm', 'vite-node', 'esno', 'babel-node', 'jiti']);
export const NPX_RUNNER_CODE_OPTIONS: readonly string[] = Object.freeze(['-e', '--eval', '-p', '--print', '-r', '--require', '--import', '--loader']);
/** An argument longer than this carries code or content, not an option or a path. */
export const NPX_ARG_MAX_CHARS = 300;

/** The code-carrying option an argument of `bin` is, or null. */
export function codeOption(bin: string, arg: string): string | null {
  const options = NPX_NODE_RUNNERS.includes(bin) ? [...NPX_CODE_OPTIONS, ...NPX_RUNNER_CODE_OPTIONS] : NPX_CODE_OPTIONS;
  return options.find((o) => arg === o || arg.startsWith(`${o}:`) || arg.startsWith(`${o}=`)) ?? null;
}

/** `args` for `npx --no-install`: an installed binary first, no long-running use. */
export function decideNpxArgs(args: unknown, isInstalled: (bin: string) => boolean): Decision {
  if (!Array.isArray(args) || args.length === 0 || !args.every((a) => typeof a === 'string')) {
    return refuse('args must be a non-empty list of strings, the binary first.');
  }
  const list = args as string[];
  const bin = list[0]!;
  if (bin.startsWith('-')) return refuse(`"${bin}": options before the binary are not allowed (they include -c, a shell command, and -p, a package download).`);
  if (!/^[A-Za-z0-9@._/-]+$/.test(bin) || !isInstalled(bin)) {
    return refuse(`"${bin}" is not installed in this project's node_modules/.bin; npx runs only installed binaries.`);
  }
  if (NPX_REFUSED_BINARIES.includes(bin)) return refuse(`"${bin}" starts a server or watcher.`);
  if (NPX_BARE_SERVERS.includes(bin) && list.length === 1) return refuse(`"${bin}" with no subcommand starts a dev server; give a subcommand such as build.`);
  const watch = list.find((a) => WATCH_FLAGS.has(a));
  if (watch) return refuse(`"${watch}" starts a watcher that never finishes.`);
  if (list[1] !== undefined && SERVER_WORDS.includes(list[1])) return refuse(`"${bin} ${list[1]}" starts a server or watcher.`);
  const rest = list.slice(1);
  const code = rest.map((a) => codeOption(bin, a)).find((o) => o !== null);
  if (code) return refuse(`"${code}" hands ${bin} code to run or to write into a file; write files with specship_edit and run a script that is part of the project.`);
  const long = rest.find((a) => a.length > NPX_ARG_MAX_CHARS || /[\r\n]/.test(a));
  if (long !== undefined) {
    return refuse(`an argument of ${long.length} characters${/[\r\n]/.test(long) ? ' with a line break' : ''} carries code or file content, not an option; write files with specship_edit.`);
  }
  return allow(['--no-install', ...list]);
}

/** Look for `node_modules/.bin/<bin>` in `folder` and each folder above it up to `stopAt`. */
export function findInstalledBin(folder: string, stopAt: string, bin: string): boolean {
  let dir = path.resolve(folder);
  const names = isWindows ? [`${bin}.cmd`, bin] : [bin];
  for (;;) {
    if (names.some((n) => fs.existsSync(path.join(dir, 'node_modules', '.bin', n)))) return true;
    if (samePath(dir, path.resolve(stopAt))) return false;
    const up = path.dirname(dir);
    if (up === dir || !isInside(up, stopAt)) return false;
    dir = up;
  }
}

// ---------------------------------------------------------------- REQ-BUILD-006

/** The first word of a script name: `dev:api` → `dev`. */
export const firstWord = (name: string): string => name.split(/[:.\-]/)[0] ?? name;

/** Script names npm_run refuses: servers and watchers by first word. */
export const SCRIPT_REFUSED_WORDS: readonly string[] = Object.freeze(['dev', 'start', 'serve', 'watch', 'preview']);

export function decideNpmScript(scripts: Record<string, unknown> | null | undefined, script: unknown, args: unknown = []): Decision {
  if (typeof script !== 'string' || script.trim() === '') return refuse('script must be the name of an npm script.');
  const defined = scripts && typeof scripts === 'object' ? Object.keys(scripts) : [];
  if (!defined.includes(script)) {
    return refuse(`"${script}" is not a script in package.json (defined: ${defined.join(', ') || 'none'}).`);
  }
  if (SCRIPT_REFUSED_WORDS.includes(firstWord(script))) return refuse(`"${script}" starts a server or watcher.`);
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) return refuse('args must be a list of strings.');
  const watch = (args as string[]).find((a) => WATCH_FLAGS.has(a));
  if (watch) return refuse(`"${watch}" starts a watcher that never finishes.`);
  return allow([...(args as string[])]);
}

// ---------------------------------------------------------------- REQ-BUILD-016

const PUBLISH = [
  ['npm', 'publish'], ['npm', 'unpublish'], ['npm', 'deprecate'], ['npm', 'dist-tag'],
  ['yarn', 'publish'], ['pnpm', 'publish'],
] as const;

const commandName = (t: string): string => t.split(/[\\/]/).pop() ?? t;

/** Why one command part is refused, or null (REQ-BUILD-016). */
export function refusedCommandPart(part: string): string | null {
  const tokens = part.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = commandName(tokens[i]!);
    const next = tokens[i + 1];
    if (t === 'nodemon') return 'runs nodemon, a watcher';
    if (t === 'vite' && (next === undefined || next.startsWith('-') || ['dev', 'serve', 'preview'].includes(next))) {
      return 'runs vite as a dev server';
    }
    if (PUBLISH.some(([a, b]) => t === a && next === b)) return `publishes (${t} ${next})`;
    if (t === 'npm' && next === 'start') return 'calls npm start, a server';
    if (tokens[i] === '--watch' || tokens[i]!.startsWith('--watch=')) return 'passes --watch';
  }
  return null;
}

/** Split a script command into the parts a shell would run one by one. */
export const commandParts = (command: string): string[] => command.split(/&&|\|\||;|\||&/).map((p) => p.trim()).filter(Boolean);

/** The scripts a command part runs with `npm run <name>`, `npm run-script <name>` or `npm test`. */
function calledScripts(part: string): string[] {
  const tokens = part.trim().split(/\s+/);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (commandName(tokens[i]!) !== 'npm') continue;
    const verb = tokens[i + 1];
    if ((verb === 'run' || verb === 'run-script') && tokens[i + 2] && !tokens[i + 2]!.startsWith('-')) out.push(tokens[i + 2]!);
    if (verb === 'test' || verb === 't') out.push('test');
  }
  return out;
}

/**
 * Every command npm would run for `name`: the script, its pre/post scripts and
 * the scripts they call, to a fixed point (REQ-BUILD-016.P1).
 */
export function reachableScripts(scripts: Record<string, string>, name: string): string[] {
  const seen = new Set<string>();
  const queue = [name];
  while (queue.length) {
    const n = queue.shift()!;
    if (seen.has(n) || typeof scripts[n] !== 'string') continue;
    seen.add(n);
    for (const lifecycle of [`pre${n}`, `post${n}`]) if (typeof scripts[lifecycle] === 'string') queue.push(lifecycle);
    for (const part of commandParts(scripts[n]!)) queue.push(...calledScripts(part));
  }
  return [...seen];
}

export function decideScriptCommands(scripts: Record<string, unknown>, name: string): Decision<string[]> {
  const strings = Object.fromEntries(Object.entries(scripts).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  for (const n of reachableScripts(strings, name)) {
    for (const part of commandParts(strings[n]!)) {
      const why = refusedCommandPart(part);
      if (why) return refuse(`script "${n}" (${part}) ${why}.`);
    }
  }
  return allow(reachableScripts(strings, name));
}

// ---------------------------------------------------------------- REQ-BUILD-009

const MVN_REFUSED_EXACT = new Set([
  'deploy', 'site-deploy', 'spring-boot:run', 'jetty:run', 'quarkus:dev',
  'dependency:purge-local-repository', 'build-helper:remove-project-artifact', 'archetype:generate',
]);
const MVN_REFUSED_PREFIX = ['release:', 'wagon:'];
const MVN_INTERACTIVE = new Set(['-Dinteractive=true', '-DinteractiveMode=true']);

const mvnRefusedGoal = (g: string): boolean =>
  MVN_REFUSED_EXACT.has(g) || MVN_REFUSED_PREFIX.some((p) => g.startsWith(p)) || /^tomcat\d*:run(-war)?$/.test(g);

/** `goals` for Maven: batch mode, no publishing, servers, purges or prompts. */
export function decideMvnGoals(goals: unknown, folder: string): Decision {
  if (!Array.isArray(goals) || goals.length === 0 || !goals.every((g) => typeof g === 'string')) {
    return refuse('goals must be a non-empty list of strings.');
  }
  const list = goals as string[];
  const bad = list.find(mvnRefusedGoal);
  if (bad) return refuse(`"${bad}" publishes, starts a server, deletes from the local repository or prompts.`);
  const prompt = list.find((g) => MVN_INTERACTIVE.has(g));
  if (prompt) return refuse(`"${prompt}" makes Maven wait for answers.`);
  if (list.includes('help:evaluate') && !list.includes('-DforceStdout')) {
    return refuse('"help:evaluate" waits for input without -DforceStdout; add -q -DforceStdout.');
  }
  for (let i = 0; i < list.length; i++) {
    const g = list[i]!;
    let pom: string | undefined;
    if (g === '-f' || g === '--file') pom = list[i + 1];
    else if (g.startsWith('--file=')) pom = g.slice('--file='.length);
    if (pom !== undefined && !isInside(path.resolve(folder, pom), folder)) {
      return refuse(`the POM ${pom} is outside ${folder}.`);
    }
    if ((g === '-f' || g === '--file') && pom === undefined) return refuse(`${g} needs a POM path.`);
  }
  const batch = list.includes('-B') || list.includes('--batch-mode');
  return allow(batch ? [...list] : ['-B', ...list]);
}

/** The Maven command for a folder: its wrapper when present, else mvn on PATH. */
export function mavenCommand(folder: string): string {
  const wrapper = path.join(folder, isWindows ? 'mvnw.cmd' : 'mvnw');
  if (fs.existsSync(wrapper)) return wrapper;
  return isWindows ? 'mvn.cmd' : 'mvn';
}

// ---------------------------------------------------------------- REQ-SHELL-009

/** Gradle build files that mark a Gradle project folder. */
export const GRADLE_BUILD_FILES: readonly string[] = Object.freeze(['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']);

/** Tasks that publish, start a server or keep running; matched on the task name after any `:project:` path. */
const GRADLE_REFUSED_TASK = /^(publish\w*|upload\w*|artifactoryPublish|artifactoryDeploy|bootRun|run|quarkusDev|appRun|appStart|jettyRun|tomcatRun|wrapper|init)$/i;
const GRADLE_REFUSED_OPTIONS = new Set(['-t', '--continuous', '--scan', '--no-daemon-forever', '-I', '--init-script', '--watch-fs']);

export function decideGradleTasks(tasks: unknown): Decision {
  if (!Array.isArray(tasks) || tasks.length === 0 || !tasks.every((t) => typeof t === 'string')) {
    return refuse('tasks must be a non-empty list of strings.');
  }
  const list = (tasks as string[]).map((t) => t.trim()).filter(Boolean);
  if (list.length === 0) return refuse('tasks must be a non-empty list of strings.');
  for (const t of list) {
    if (/[\0\r\n]/.test(t)) return refuse('a task contains a control character.');
    const opt = t.split('=')[0]!;
    if (GRADLE_REFUSED_OPTIONS.has(opt)) return refuse(`"${t}" keeps Gradle running, uploads a build scan or runs an init script.`);
    if (!t.startsWith('-')) {
      const name = t.split(':').filter(Boolean).pop() ?? t;
      if (GRADLE_REFUSED_TASK.test(name)) return refuse(`"${t}" publishes, starts a server or changes the Gradle setup; start the app with specship_god_service_start.`);
    }
  }
  const plain = list.some((t) => t.startsWith('--console'));
  return allow(plain ? list : [...list, '--console=plain']);
}

/** True when the folder holds a Gradle build file. */
export const isGradleFolder = (folder: string): boolean => GRADLE_BUILD_FILES.some((f) => fs.existsSync(path.join(folder, f)));

/**
 * The Gradle command for a folder: the wrapper in the folder or the nearest
 * parent up to `scopeRoot`, else gradle on PATH.
 */
export function gradleCommand(folder: string, scopeRoot: string, platform: NodeJS.Platform = process.platform): string {
  const name = platform === 'win32' ? 'gradlew.bat' : 'gradlew';
  let dir = path.resolve(folder);
  const stop = path.resolve(scopeRoot);
  for (;;) {
    const w = path.join(dir, name);
    if (fs.existsSync(w)) return w;
    if (samePath(dir, stop) || !isInside(dir, stop)) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return platform === 'win32' ? 'gradle.bat' : 'gradle';
}

// ---------------------------------------------------------------- REQ-SHELL-010

export const NPM_INSTALL_FLAGS: readonly string[] = Object.freeze([
  '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund', '--prefer-offline', '--omit=dev', '--include=dev',
]);

/** `npm ci` or `npm install` with only allowed flags; never a package name (REQ-SHELL-010). */
export function decideNpmInstall(mode: unknown, args: unknown, hasLockfile: boolean): Decision {
  if (mode !== undefined && mode !== 'ci' && mode !== 'install') return refuse('mode must be "ci" or "install".');
  const list = args === undefined ? [] : args;
  if (!Array.isArray(list) || !list.every((a) => typeof a === 'string')) return refuse('args must be a list of flags.');
  const bad = (list as string[]).find((a) => !NPM_INSTALL_FLAGS.includes(a));
  if (bad !== undefined) {
    return refuse(bad.startsWith('-')
      ? `"${bad}" is not allowed; allowed flags: ${NPM_INSTALL_FLAGS.join(', ')}.`
      : `"${bad}" looks like a package; adding or upgrading a dependency is left to the developer.`);
  }
  const m = mode ?? (hasLockfile ? 'ci' : 'install');
  if (m === 'ci' && !hasLockfile) return refuse('npm ci needs a package-lock.json or npm-shrinkwrap.json; use mode "install".');
  return allow([m as string, ...(list as string[])]);
}

// ---------------------------------------------------------------- REQ-BUILD-010

export const VERSION_LIMIT_DEFAULT = 15;
export const VERSION_LIMIT_MAX = 100;

export function clampVersionLimit(limit: unknown): number {
  if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 1) return Math.min(VERSION_LIMIT_MAX, Math.floor(limit));
  return VERSION_LIMIT_DEFAULT;
}

const PACKAGE_SPEC = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[A-Za-z0-9.^~<>=| *-]+)?$/;

/** A valid npm package name, optionally scoped, optionally with `@version`. */
export function isNpmPackageSpec(spec: unknown): boolean {
  return typeof spec === 'string' && PACKAGE_SPEC.test(spec);
}

/** A field for `npm view`: a property name or dotted path. */
export const isNpmViewField = (field: unknown): boolean => typeof field === 'string' && /^[A-Za-z][\w-]*(\.[\w-]+)*$/.test(field);

// ---------------------------------------------------------------- REQ-BUILD-011

export const NPM_CONFIG_KEYS: readonly string[] = Object.freeze([
  'registry', 'proxy', 'https-proxy', 'noproxy', 'strict-ssl', 'cafile', 'prefix', 'cache', 'fetch-timeout', 'fetch-retries',
]);

export function decideConfigKey(key: unknown): Decision<string> {
  if (typeof key !== 'string') return refuse('key must be a string.');
  if (NPM_CONFIG_KEYS.includes(key) || /^@[a-z0-9][a-z0-9._-]*:registry$/.test(key)) return allow(key);
  return refuse(`"${key}" is not a readable npm setting; allowed: ${NPM_CONFIG_KEYS.join(', ')}, @<scope>:registry. Credentials are never shown.`);
}

/** Remove a user name and password from a URL value; other values are unchanged. */
export function redactConfigValue(value: string): string {
  return value.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/\s]*@/i, '$1');
}

// ---------------------------------------------------------------- REQ-BUILD-012

export const DEPTH_MAX = 3;

export function clampDepth(depth: unknown): number {
  if (typeof depth === 'number' && Number.isFinite(depth) && depth >= 0) return Math.min(DEPTH_MAX, Math.floor(depth));
  return 0;
}

export const AUDIT_LEVELS: readonly string[] = Object.freeze(['info', 'low', 'moderate', 'high', 'critical']);

// ---------------------------------------------------------------- REQ-BUILD-014

export interface BuildRules {
  runMs: number;
  mavenMs: number;
  registryMs: number;
  localMs: number;
  /** Set when part of the config could not be used. */
  warning?: string;
}

const LIMITS = [
  ['runSeconds', 'runMs', 180],
  ['mavenSeconds', 'mavenMs', 300],
  ['registrySeconds', 'registryMs', 30],
  ['localSeconds', 'localMs', 15],
] as const;

/** Read the `build` section of `<projectRoot>/specship.config.json`. */
export function loadBuildRules(projectRoot: string): BuildRules {
  const rules: BuildRules = { runMs: 180_000, mavenMs: 300_000, registryMs: 30_000, localMs: 15_000 };
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(projectRoot, 'specship.config.json'), 'utf-8');
  } catch {
    return rules;
  }
  let cfg: unknown;
  try {
    cfg = JSON.parse(raw);
  } catch {
    return { ...rules, warning: 'specship.config.json is not valid JSON; using the default build time limits.' };
  }
  const section = cfg && typeof cfg === 'object' ? (cfg as Record<string, unknown>).build : undefined;
  if (section === undefined) return rules;
  if (!section || typeof section !== 'object' || Array.isArray(section)) {
    return { ...rules, warning: 'specship.config.json: "build" must be an object; using the default build time limits.' };
  }
  const bad: string[] = [];
  for (const [key, field] of LIMITS) {
    const v = (section as Record<string, unknown>)[key];
    if (v === undefined) continue;
    if (typeof v === 'number' && Number.isInteger(v) && v >= 5 && v <= 3600) rules[field] = v * 1000;
    else bad.push(key);
  }
  if (bad.length) {
    rules.warning = `specship.config.json: build.${bad.join(', build.')} must be a whole number of seconds from 5 to 3600; using the default for ${bad.length === 1 ? 'it' : 'them'}.`;
  }
  return rules;
}
