/**
 * The god build tools (BUILD-DOC). Client Gemini CLI installs run without
 * YOLO mode, so each node, npm, npx or mvn shell command asks for
 * confirmation; serving them as SpecShip MCP tools lets the developer trust
 * the specship server once.
 *
 * Five tools run project code (node_run, npx_run, npm_run, npm_test,
 * mvn_run); seven only read (npm_scripts and six npm queries). All of them
 * stay inside the project (REQ-BUILD-001), run with no shell and within time
 * and output limits (REQ-BUILD-002), and report failures as errors
 * (REQ-BUILD-003). The rules themselves live in src/buildtools/policy.ts.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ToolDefinition, ToolResult } from './tools';
import { decideGradleTasks, decideNpmInstall, gradleCommand, isGradleFolder, cmdSafeArgs, clampDepth, clampVersionLimit, decideConfigKey, decideMvnGoals, decideNodeArgs, decideNodeScript, decideNpmScript, decideNpxArgs, decideScriptCommands, findInstalledBin, isNpmPackageSpec, isNpmViewField, loadBuildRules, mavenCommand, redactConfigValue, scopeBuildPath, AUDIT_LEVELS, SCRIPT_REFUSED_WORDS, firstWord, type BuildRules, type Decision } from '../buildtools/policy';
import { projectRepos } from '../git/policy';
import { activeBypass, readWorkState, resolveWorkRoot } from '../guard/work-state';
import { decideWrite } from '../guard/guardrails';
import { guardAllowGlobs } from '../guard/hook';
import { isModulePath, isTestFilter, summarizeTestReports } from '../buildtools/test-results';
import { runProgram, programEnv, type RunResult } from '../exec/run';
import { findProgram, launchCommand } from '../services/manager';
import * as os from 'os';

const PREFER = 'Use this, not the shell.';
const RUNS_CODE = 'Runs project code.';

const PROJECT_PATH = {
  type: 'string',
  description: 'Folder to run in, e.g. "web", or a worktree (default: the project root).',
} as const;
const STRINGS = (description: string) => ({ type: 'array', items: { type: 'string' }, description });

export const buildToolDefinitions: ToolDefinition[] = [
  {
    name: 'specship_god_node_run',
    description: `Run a Node.js script file in the project, e.g. ["scripts/build.mjs"] or ["--check", "src/a.js"]. Allowed options before the file: --check, -c, --test, --enable-source-maps, --no-warnings, --trace-warnings, --trace-uncaught. Code on the command line (-e, -p), preloads (--require, --import), --inspect, the REPL and --watch are refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { args: STRINGS('Options, then the script path, then the script\'s own arguments.'), projectPath: PROJECT_PATH }, required: ['args'] },
  },
  {
    name: 'specship_god_npx_run',
    description: `Run a binary installed in the project's node_modules/.bin through npx --no-install, e.g. ["tsc", "--noEmit"], ["prettier", "--check", "src/"], ["eslint", "src/"]. Never downloads a package. Dev servers, watchers and arguments that carry code (--banner, -e) are refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { args: STRINGS('The binary name, then its arguments.'), projectPath: PROJECT_PATH }, required: ['args'] },
  },
  {
    name: 'specship_god_npm_run',
    description: `Run an npm script defined in package.json (e.g. build, lint, typecheck, format) and return its output. Scripts that start servers or watchers (dev, start, serve, watch, preview, or a command running nodemon, a vite dev server or --watch) and scripts that publish are refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { script: { type: 'string', description: 'The script name, e.g. "build".' }, args: STRINGS('Extra arguments passed to the script after "--".'), projectPath: PROJECT_PATH }, required: ['script'] },
  },
  {
    name: 'specship_god_npm_test',
    description: `Run the project's npm test script once, in CI mode, optionally for one test file or pattern and with extra runner flags. Watch mode is refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { testPattern: { type: 'string', description: 'A test file name or pattern, passed to the test runner.' }, args: STRINGS('Extra flags for the test runner.'), projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_god_npm_scripts',
    description: `List the npm scripts in package.json with their commands, plus the package name, version, packageManager and engines, and which scripts specship_god_npm_run would refuse. Reads the file only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_god_mvn_run',
    description: `Run Maven goals in batch mode in a folder with a pom.xml, using the project's Maven wrapper when present, e.g. ["clean", "test"], ["test", "-Dtest=UserServiceTest"], ["package", "-DskipTests"], ["dependency:tree"]. Publishing (deploy, release:*), servers (spring-boot:run, quarkus:dev, jetty:run), local-repository purges and interactive goals are refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { goals: STRINGS('Maven goals and flags.'), projectPath: PROJECT_PATH }, required: ['goals'] },
  },
  {
    name: 'specship_god_npm_view',
    description: `Query package metadata (versions, dist-tags, dependencies, engines) from the npm registry configured for the folder, e.g. a company Artifactory. "versions" is cut to the latest limit (default 15, at most 100). Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        packageName: { type: 'string', description: 'Package name, optionally scoped and with @version, e.g. "@tanstack/react-query", "lodash@^4".' },
        field: { type: 'string', description: 'One field, e.g. "versions", "dist-tags", "dependencies", "engines", "dist-tags.latest".' },
        limit: { type: 'number', description: 'Most recent versions to return for "versions" (default 15, at most 100).' },
        projectPath: PROJECT_PATH,
      },
      required: ['packageName'],
    },
  },
  {
    name: 'specship_god_npm_config_get',
    description: `Read one npm setting as the folder sees it: registry, @scope:registry, proxy, https-proxy, noproxy, strict-ssl, cafile, prefix, cache, fetch-timeout or fetch-retries. Credentials are never shown. Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { key: { type: 'string', description: 'The setting, e.g. "registry".' }, projectPath: PROJECT_PATH }, required: ['key'] },
  },
  {
    name: 'specship_god_npm_explain',
    description: `Explain why a package is installed: which dependencies require it (npm explain). Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { packageName: { type: 'string', description: 'The package, e.g. "semver".' }, projectPath: PROJECT_PATH }, required: ['packageName'] },
  },
  {
    name: 'specship_god_npm_ls',
    description: `List installed packages and versions (npm ls), direct dependencies by default, optionally one package and a depth up to 3. Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { packageName: { type: 'string', description: 'Only show this package in the tree.' }, depth: { type: 'number', description: 'Tree depth, 0 to 3 (default 0).' }, projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_god_npm_outdated',
    description: `Report dependencies with newer versions in the registry (npm outdated), as JSON. Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_god_npm_audit',
    description: `Report known vulnerabilities in the project's dependencies (npm audit, never audit fix), as JSON, keeping only those at or above level. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: { level: { type: 'string', enum: [...AUDIT_LEVELS], description: 'Lowest severity to report (default "info").' }, projectPath: PROJECT_PATH },
    },
  },
];

// REQ-SHELL-009..011: Gradle, installing locked dependencies, and the toolchain.
buildToolDefinitions.push(
  {
    name: 'specship_god_gradle_run',
    description: `Run Gradle tasks in a folder with a Gradle build, using the project's wrapper (gradlew / gradlew.bat) when present, e.g. ["clean", "build"], ["test", "--tests", "com.acme.UserServiceTest"], [":api:test"], ["dependencies"]. Publishing (publish*, upload*), servers (bootRun, run, quarkusDev), continuous builds and build scans are refused; start the app with specship_god_service_start. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { tasks: STRINGS('Gradle tasks and flags.'), projectPath: PROJECT_PATH }, required: ['tasks'] },
  },
  {
    name: 'specship_god_npm_install',
    description: `Install exactly the dependencies package.json and the lockfile name: mode "ci" (npm ci, the default when a lockfile exists) or "install" (npm install with no package names). Allowed flags: --ignore-scripts, --legacy-peer-deps, --no-audit, --no-fund, --prefer-offline, --omit=dev, --include=dev. Adding or upgrading a package is refused. Uses the registry configured for the folder. ${RUNS_CODE} ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['ci', 'install'], description: 'ci or install (default: ci with a lockfile, else install).' },
        args: STRINGS('Allowed flags only, e.g. ["--legacy-peer-deps"].'),
        projectPath: PROJECT_PATH,
      },
    },
  },
  {
    name: 'specship_god_toolchain',
    description: `Report which developer tools are installed and where, in one call: for java, javac, mvn, gradle, node, npm, git, docker, python, go and dotnet the full path and version, plus the project's Maven and Gradle wrappers, JAVA_HOME, MAVEN_HOME, M2_HOME, GRADLE_HOME, the OS and the PATH folders. Replaces java -version, mvn -v, node -v, where/which and echo %JAVA_HOME%. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        tools: STRINGS('Only these tools, e.g. ["java", "mvn"] (default all).'),
        projectPath: PROJECT_PATH,
      },
    },
  },
);

// REQ-BUILD-017/018: test runs with a parsed result.
const TEST_RESULT = 'Returns JSON: exitCode, tests, failures, errors, skipped, each failing test\'s class, name and message, and the last 200 lines of output, read from the JUnit XML reports this run wrote.';
buildToolDefinitions.push(
  {
    name: 'specship_god_mvn_test',
    description: `Run the Maven test phase once in batch mode (the project's mvnw when present), optionally for one test (-Dtest) or one module (-pl <module> -am). ${TEST_RESULT} Use this for "run the tests" in a pom.xml project instead of mvn test in the shell. ${RUNS_CODE} ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        test: { type: 'string', description: 'A test class, Class#method or pattern, e.g. "UserServiceTest" or "UserServiceTest#creates*".' },
        module: { type: 'string', description: 'A module folder, e.g. "payments".' },
        args: STRINGS('Extra Maven flags, e.g. ["-Dspring.profiles.active=test"].'),
        projectPath: PROJECT_PATH,
      },
    },
  },
  {
    name: 'specship_god_gradle_test',
    description: `Run the Gradle test task once (the project's gradlew when present, no daemon, plain console), optionally filtered (--tests) or for one project (":<module>:test"). ${TEST_RESULT} Use this for "run the tests" in a Gradle project instead of gradle test in the shell. ${RUNS_CODE} ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        test: { type: 'string', description: 'A --tests filter, e.g. "com.acme.UserServiceTest" or "*ServiceTest".' },
        module: { type: 'string', description: 'A Gradle project path, e.g. "app" or "services:payments".' },
        args: STRINGS('Extra Gradle flags.'),
        projectPath: PROJECT_PATH,
      },
    },
  },
);

export const BUILD_TOOL_NAMES: readonly string[] = buildToolDefinitions.map((t) => t.name);

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const fail = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }], isError: true });
const json = (v: unknown): ToolResult => text(JSON.stringify(v, null, 2));

const seconds = (ms: number): string => `${Number((ms / 1000).toFixed(1))} s`;

/** The cut note and the output, for a program whose output passed the limit. */
const withCut = (r: RunResult): string => (r.truncated ? `[output cut: showing the last 1 MB]\n${r.stdout}` : r.stdout);

/** The error result for a program that did not succeed (REQ-BUILD-003). */
export function programFailure(label: string, r: RunResult): ToolResult {
  if (r.timedOut) return fail(`${label} was stopped after ${seconds(r.timeoutMs)}, its time limit.\n${withCut(r)}`.trimEnd());
  const first = r.code === 127 ? `${label} could not start: ${r.stderr}` : `${label} failed with exit code ${r.code}`;
  const body = [withCut(r).trimEnd(), r.code === 127 ? '' : r.stderr].filter(Boolean).join('\n');
  return fail(body ? `${first}\n${body}` : first);
}

/** How to start npm or npx without a shell. */
function npmProgram(which: 'npm' | 'npx'): { command: string; prefix: string[] } | string {
  if (process.platform !== 'win32') return { command: which, prefix: [] };
  // Windows: npm.cmd needs cmd.exe, so run npm's own script with node.
  const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', `${which}-cli.js`);
  if (!fs.existsSync(cli)) return `${which} was not found next to ${process.execPath} (looked for ${cli}).`;
  return { command: process.execPath, prefix: [cli] };
}

interface Ctx {
  folder: string;
  rules: BuildRules;
  scopeRoot: string;
  /** The served project, for the work state. */
  projectRoot: string;
}

async function runNpm(which: 'npm' | 'npx', args: string[], ctx: Ctx, timeoutMs: number): Promise<RunResult | string> {
  const p = npmProgram(which);
  if (typeof p === 'string') return p;
  return runProgram(p.command, [...p.prefix, ...args], { cwd: ctx.folder, timeoutMs, keep: 'tail', mergeStderr: true });
}

function readPackageJson(folder: string): { pkg: Record<string, unknown> } | string {
  const file = path.join(folder, 'package.json');
  if (!fs.existsSync(file)) return `There is no package.json in ${folder}.`;
  try {
    const pkg = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return `${file} is not a JSON object.`;
    return { pkg };
  } catch (e) {
    return `${file} is not valid JSON: ${(e as Error).message}`;
  }
}

const scriptsOf = (pkg: Record<string, unknown>): Record<string, unknown> =>
  pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts) ? (pkg.scripts as Record<string, unknown>) : {};

/** The output of a finished program as a result, or its failure. */
function finished(label: string, r: RunResult | string, empty: string): ToolResult {
  if (typeof r === 'string') return fail(r);
  if (r.timedOut || r.code !== 0) return programFailure(label, r);
  return text(withCut(r).trimEnd() || empty);
}

/** Parse npm's --json output; null when it is not JSON. */
function parseJson(r: RunResult): unknown {
  try { return JSON.parse(r.stdout); } catch { return null; }
}

const NEEDS_PACKAGE_JSON = new Set([
  'specship_god_npx_run', 'specship_god_npm_run', 'specship_god_npm_test', 'specship_god_npm_scripts',
  'specship_god_npm_explain', 'specship_god_npm_ls', 'specship_god_npm_outdated', 'specship_god_npm_audit',
  'specship_god_npm_install',
]);

/** Handle one build tool. `projectRoot` is the project the server serves. */
export async function handleBuildTool(toolName: string, args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const scope = await scopeBuildPath(projectRoot, args.projectPath);
  if (!scope.ok) return fail(scope.reason);
  const folder = scope.path;
  const repos = await projectRepos(projectRoot);
  const scopeRoot = [repos?.root, ...(repos?.worktrees ?? [])].find((r) => r && (folder === r || folder.startsWith(r + path.sep))) ?? folder;
  const rules = loadBuildRules(projectRoot);
  const ctx: Ctx = { folder, rules, scopeRoot, projectRoot };
  const result = await dispatch(toolName, args, ctx);
  if (rules.warning && !result.isError) result.content.push({ type: 'text', text: `Configuration warning: ${rules.warning}` });
  else if (rules.warning) result.content[0]!.text += `\nConfiguration warning: ${rules.warning}`;
  return result;
}

async function dispatch(toolName: string, args: Record<string, unknown>, ctx: Ctx): Promise<ToolResult> {
  const { folder, rules } = ctx;
  let pkg: Record<string, unknown> = {};
  if (NEEDS_PACKAGE_JSON.has(toolName)) {
    const read = readPackageJson(folder);
    if (typeof read === 'string') return fail(read);
    pkg = read.pkg;
  }
  const refused = (d: Decision<unknown>): ToolResult | null => (d.allow ? null : fail(d.reason));

  switch (toolName) {
    case 'specship_god_node_run': {
      const d = decideNodeArgs(args.args, folder);
      if (!d.allow) return fail(d.reason);
      // A script the agent can have written is not run outside a build (REQ-BUILD-004.A5).
      const workRoot = resolveWorkRoot(ctx.projectRoot);
      const state = readWorkState(workRoot);
      const mayWrite = (script: string): boolean => {
        const rel = path.relative(ctx.projectRoot, path.resolve(folder, script));
        return decideWrite({ state: state.state, bypass: !!activeBypass(state), projectRoot: ctx.projectRoot, allowGlobs: guardAllowGlobs(ctx.projectRoot) }, rel).allow;
      };
      const s = decideNodeScript(d.value, state.state === 'building', mayWrite);
      if (!s.allow) return fail(s.reason);
      const r = await runProgram(process.execPath, d.value, { cwd: folder, timeoutMs: rules.runMs, keep: 'tail', mergeStderr: true });
      return finished(`node ${d.value.join(' ')}`, r, 'The script finished with no output.');
    }
    case 'specship_god_npx_run': {
      const d = decideNpxArgs(args.args, (bin) => findInstalledBin(folder, ctx.scopeRoot, bin));
      if (!d.allow) return fail(d.reason);
      const r = await runNpm('npx', d.value, ctx, rules.runMs);
      return finished(`npx ${d.value.slice(1).join(' ')}`, r, 'The command finished with no output.');
    }
    case 'specship_god_npm_run': {
      const scripts = scriptsOf(pkg);
      const d = decideNpmScript(scripts, args.script, args.args ?? []);
      if (!d.allow) return fail(d.reason);
      const c = refused(decideScriptCommands(scripts, args.script as string));
      if (c) return c;
      const npmArgs = ['run', args.script as string, ...(d.value.length ? ['--', ...d.value] : [])];
      const r = await runNpm('npm', npmArgs, ctx, rules.runMs);
      return finished(`npm run ${args.script as string}`, r, 'The script finished with no output.');
    }
    case 'specship_god_npm_test': {
      const scripts = scriptsOf(pkg);
      if (typeof scripts.test !== 'string') return fail(`package.json in ${folder} has no "test" script.`);
      const extra = args.args ?? [];
      if (!Array.isArray(extra) || !extra.every((a) => typeof a === 'string')) return fail('Refused: args must be a list of strings.');
      const watch = (extra as string[]).find((a) => a === '--watch' || a === '-w' || a === '--watchAll');
      if (watch) return fail(`Refused: "${watch}" starts a watcher that never finishes.`);
      const pattern = args.testPattern;
      if (pattern !== undefined && (typeof pattern !== 'string' || pattern.startsWith('-'))) {
        return fail('Refused: testPattern must be a file name or pattern, not an option; pass runner flags in args.');
      }
      const c = refused(decideScriptCommands(scripts, 'test'));
      if (c) return c;
      const rest = [...(pattern ? [pattern] : []), ...(extra as string[])];
      const r = await runNpm('npm', ['test', ...(rest.length ? ['--', ...rest] : [])], ctx, rules.runMs);
      return finished('npm test', r, 'The tests finished with no output.');
    }
    case 'specship_god_npm_scripts': {
      const scripts = scriptsOf(pkg);
      const list = Object.entries(scripts).filter(([, v]) => typeof v === 'string').map(([name, command]) => {
        const byName = SCRIPT_REFUSED_WORDS.includes(firstWord(name)) ? `"${name}" starts a server or watcher.` : null;
        const byCommand = decideScriptCommands(scripts, name);
        const reason = byName ?? (byCommand.allow ? null : byCommand.reason.replace(/^Refused: /, ''));
        return { name, command, refusedByNpmRun: reason !== null, ...(reason ? { reason } : {}) };
      });
      return json({ folder, name: pkg.name, version: pkg.version, packageManager: pkg.packageManager, engines: pkg.engines, scripts: list });
    }
    case 'specship_god_mvn_run': {
      if (!fs.existsSync(path.join(folder, 'pom.xml'))) return fail(`There is no pom.xml in ${folder}.`);
      const d = decideMvnGoals(args.goals, folder);
      if (!d.allow) return fail(d.reason);
      const r = await runMaven(d.value, ctx);
      if (typeof r === 'string') return fail(r);
      return finished(`mvn ${d.value.join(' ')}`, r, 'Maven finished with no output.');
    }
    case 'specship_god_mvn_test': {
      if (!fs.existsSync(path.join(folder, 'pom.xml'))) return fail(`There is no pom.xml in ${folder}.`);
      const t = testInputs(args);
      if (typeof t === 'string') return fail(t);
      const goals = [
        'test',
        ...(t.test ? [`-Dtest=${t.test}`, '-Dsurefire.failIfNoSpecifiedTests=false'] : []),
        ...(t.module ? ['-pl', t.module, '-am'] : []),
        ...t.extra,
      ];
      const d = decideMvnGoals(goals, folder);
      if (!d.allow) return fail(d.reason);
      const started = Date.now();
      const r = await runMaven(d.value, ctx);
      if (typeof r === 'string') return fail(r);
      return testResult(summarizeTestReports(folder, 'maven', started, { exitCode: r.code, timedOut: r.timedOut, output: r.stdout }), `mvn ${d.value.join(' ')}`);
    }
    case 'specship_god_gradle_test': {
      if (!isGradleFolder(folder)) return fail(`There is no Gradle build (build.gradle, build.gradle.kts, settings.gradle) in ${folder}.`);
      const t = testInputs(args);
      if (typeof t === 'string') return fail(t);
      const task = t.module ? `:${t.module.replace(/[\\/]/g, ':').replace(/^:+|:+$/g, '')}:test` : 'test';
      const tasks = [task, ...(t.test ? ['--tests', t.test] : []), ...t.extra, '--console=plain', '--no-daemon'];
      const d = decideGradleTasks(tasks);
      if (!d.allow) return fail(d.reason);
      const gradle = gradleCommand(folder, ctx.scopeRoot);
      const launch = launchCommand(gradle, d.value);
      if (typeof launch === 'string') return fail(launch);
      const started = Date.now();
      const r = await runProgram(launch.command, launch.args, {
        cwd: folder, timeoutMs: rules.mavenMs, keep: 'tail', mergeStderr: true, windowsVerbatimArguments: launch.windowsVerbatimArguments,
      });
      return testResult(summarizeTestReports(folder, 'gradle', started, { exitCode: r.code, timedOut: r.timedOut, output: r.stdout }), `gradle ${d.value.join(' ')}`);
    }
    case 'specship_god_gradle_run': {
      if (!isGradleFolder(folder)) return fail(`There is no Gradle build (build.gradle, build.gradle.kts, settings.gradle) in ${folder}.`);
      const d = decideGradleTasks(args.tasks);
      if (!d.allow) return fail(d.reason);
      const gradle = gradleCommand(folder, ctx.scopeRoot);
      const launch = launchCommand(gradle, d.value);
      if (typeof launch === 'string') return fail(launch);
      const r = await runProgram(launch.command, launch.args, {
        cwd: folder, timeoutMs: rules.mavenMs, keep: 'tail', mergeStderr: true, windowsVerbatimArguments: launch.windowsVerbatimArguments,
      });
      return finished(`gradle ${d.value.join(' ')}`, r, 'Gradle finished with no output.');
    }
    case 'specship_god_npm_install': {
      const hasLock = ['package-lock.json', 'npm-shrinkwrap.json'].some((f) => fs.existsSync(path.join(folder, f)));
      const d = decideNpmInstall(args.mode, args.args, hasLock);
      if (!d.allow) return fail(d.reason);
      const r = await runNpm('npm', d.value, ctx, rules.mavenMs);
      return finished(`npm ${d.value.join(' ')}`, r, `npm ${d.value[0]} finished.`);
    }
    case 'specship_god_toolchain':
      return handleToolchain(args, ctx);
    case 'specship_god_npm_view': {
      if (!isNpmPackageSpec(args.packageName)) return fail(`Refused: "${String(args.packageName)}" is not a valid npm package name.`);
      if (args.field !== undefined && !isNpmViewField(args.field)) return fail(`Refused: "${String(args.field)}" is not a package field name.`);
      const limit = clampVersionLimit(args.limit);
      const r = await runNpm('npm', ['view', args.packageName as string, ...(args.field ? [args.field as string] : []), '--json'], ctx, rules.registryMs);
      if (typeof r === 'string') return fail(r);
      if (r.timedOut || r.code !== 0) return programFailure(`npm view ${args.packageName as string}`, r);
      let data = parseJson(r);
      if (data === null) return text(r.stdout.trim() || 'No data.');
      if (args.field === 'versions' && Array.isArray(data)) data = data.slice(-limit);
      else if (data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).versions)) {
        const v = (data as Record<string, unknown>).versions as unknown[];
        data = { ...(data as Record<string, unknown>), versions: v.slice(-limit) };
      }
      return json(data);
    }
    case 'specship_god_npm_config_get': {
      const d = decideConfigKey(args.key);
      if (!d.allow) return fail(d.reason);
      const r = await runNpm('npm', ['config', 'get', d.value], ctx, rules.localMs);
      if (typeof r === 'string') return fail(r);
      if (!r.timedOut && r.code !== 0 && /option is protected/.test(r.stdout + r.stderr)) {
        // npm keeps settings that hold credentials to itself (npm 11+).
        return json({ key: d.value, value: null, protected: true, note: 'npm does not show this setting because it holds credentials.', folder });
      }
      if (r.timedOut || r.code !== 0) return programFailure(`npm config get ${d.value}`, r);
      return json({ key: d.value, value: redactConfigValue(r.stdout.trim()), folder });
    }
    case 'specship_god_npm_explain': {
      if (!isNpmPackageSpec(args.packageName)) return fail(`Refused: "${String(args.packageName)}" is not a valid npm package name.`);
      const r = await runNpm('npm', ['explain', args.packageName as string, '--json'], ctx, rules.localMs);
      if (typeof r === 'string') return fail(r);
      if (r.timedOut || r.code !== 0) return programFailure(`npm explain ${args.packageName as string}`, r);
      const data = parseJson(r);
      return data === null ? text(r.stdout.trim() || 'No dependency relationships found.') : json(data);
    }
    case 'specship_god_npm_ls': {
      if (args.packageName !== undefined && !isNpmPackageSpec(args.packageName)) return fail(`Refused: "${String(args.packageName)}" is not a valid npm package name.`);
      const depth = clampDepth(args.depth);
      const r = await runNpm('npm', ['ls', ...(args.packageName ? [args.packageName as string] : []), '--depth', String(depth), '--json'], ctx, rules.localMs);
      if (typeof r === 'string') return fail(r);
      // npm ls exits 1 when the tree has problems; the tree is still the answer.
      const data = parseJson(r);
      if (data === null || r.timedOut) return programFailure('npm ls', r);
      return json(data);
    }
    case 'specship_god_npm_outdated': {
      const r = await runNpm('npm', ['outdated', '--json'], ctx, rules.registryMs);
      if (typeof r === 'string') return fail(r);
      // npm outdated exits 1 when something is outdated: that is the report.
      const data = r.timedOut ? null : r.stdout.trim() === '' ? {} : parseJson(r);
      if (data === null) return programFailure('npm outdated', r);
      return json(data);
    }
    case 'specship_god_npm_audit': {
      const level = args.level ?? 'info';
      if (typeof level !== 'string' || !AUDIT_LEVELS.includes(level)) return fail(`Refused: level must be one of ${AUDIT_LEVELS.join(', ')}.`);
      const r = await runNpm('npm', ['audit', '--json'], ctx, rules.registryMs);
      if (typeof r === 'string') return fail(r);
      // npm audit exits non-zero when it finds vulnerabilities: that is the report.
      const data = r.timedOut ? null : parseJson(r);
      if (data === null || typeof data !== 'object') return programFailure('npm audit', r);
      return json(filterAudit(data as Record<string, unknown>, level));
    }
    default:
      return fail(`Unknown build tool: ${toolName}`);
  }
}

/** Run Maven with checked arguments, through cmd.exe only for a .cmd launcher on Windows. */
async function runMaven(goals: string[], ctx: Ctx): Promise<RunResult | string> {
  const mvn = mavenCommand(ctx.folder);
  if (process.platform === 'win32') {
    // mvn.cmd / mvnw.cmd need cmd.exe: every argument must be inert there.
    if (!cmdSafeArgs(goals) || /["%^&|<>]/.test(mvn)) {
      return 'Refused: a Maven argument contains a character cmd.exe would read as syntax (& | < > ^ % " space or a line break).';
    }
    return runProgram('cmd.exe', ['/d', '/s', '/c', `""${mvn}" ${goals.join(' ')}"`], {
      cwd: ctx.folder, timeoutMs: ctx.rules.mavenMs, keep: 'tail', mergeStderr: true, windowsVerbatimArguments: true,
    });
  }
  return runProgram(mvn, goals, { cwd: ctx.folder, timeoutMs: ctx.rules.mavenMs, keep: 'tail', mergeStderr: true });
}

/** The checked `test`, `module` and `args` of a test tool (REQ-BUILD-017/018), or the refusal. */
function testInputs(args: Record<string, unknown>): { test?: string; module?: string; extra: string[] } | string {
  if (args.test !== undefined && !isTestFilter(args.test)) {
    return 'Refused: test must be a test class, Class#method or pattern (letters, digits, _ $ . # * , +), not an option or a command.';
  }
  if (args.module !== undefined && !isModulePath(args.module)) {
    return 'Refused: module must be a folder or project path inside the project, e.g. "payments".';
  }
  const extra = args.args ?? [];
  if (!Array.isArray(extra) || !extra.every((a) => typeof a === 'string')) return 'Refused: args must be a list of strings.';
  return { test: args.test as string | undefined, module: args.module as string | undefined, extra: extra as string[] };
}

/** The JSON result of a test run: an error result when the run failed or was stopped. */
function testResult(summary: ReturnType<typeof summarizeTestReports>, label: string): ToolResult {
  const body = JSON.stringify({ command: label, ...summary }, null, 2);
  if (summary.exitCode === 0 && !summary.timedOut) return text(body);
  const head = summary.timedOut
    ? `${label} was stopped at its time limit.`
    : summary.failures + summary.errors > 0
      ? `${summary.failures} test(s) failed and ${summary.errors} errored.`
      : `${label} failed with exit code ${summary.exitCode} before any test failed (see output).`;
  return fail(`${head}\n${body}`);
}

/** Keep only vulnerabilities at or above `level` in an `npm audit --json` report. */
export function filterAudit(report: Record<string, unknown>, level: string): Record<string, unknown> {
  const min = AUDIT_LEVELS.indexOf(level);
  const vulns = report.vulnerabilities;
  if (!vulns || typeof vulns !== 'object') return report;
  const kept = Object.fromEntries(
    Object.entries(vulns as Record<string, { severity?: string }>).filter(([, v]) => AUDIT_LEVELS.indexOf(v?.severity ?? 'info') >= min),
  );
  return { ...report, vulnerabilities: kept, level };
}

// ---------------------------------------------------------------- REQ-SHELL-011

/** Each tool the toolchain report covers: the programs to look for and the version arguments. */
export const TOOLCHAIN: Readonly<Record<string, { programs: string[]; args: string[] }>> = Object.freeze({
  java: { programs: ['java'], args: ['-version'] },
  javac: { programs: ['javac'], args: ['-version'] },
  mvn: { programs: ['mvn'], args: ['-v'] },
  gradle: { programs: ['gradle'], args: ['-v'] },
  node: { programs: ['node'], args: ['-v'] },
  npm: { programs: ['npm'], args: ['-v'] },
  git: { programs: ['git'], args: ['--version'] },
  docker: { programs: ['docker'], args: ['--version'] },
  python: { programs: ['python3', 'python', 'py'], args: ['--version'] },
  go: { programs: ['go'], args: ['version'] },
  dotnet: { programs: ['dotnet'], args: ['--version'] },
});
const TOOLCHAIN_TIMEOUT_MS = 10_000;
const HOME_VARS = ['JAVA_HOME', 'MAVEN_HOME', 'M2_HOME', 'GRADLE_HOME'];

/** The first non-empty output line that is not a JVM notice. */
const firstLine = (out: string): string =>
  out.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^Picked up (_JAVA_OPTIONS|JAVA_TOOL_OPTIONS)/.test(l)) ?? '';

async function probeTool(name: string, folder: string, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  const spec = TOOLCHAIN[name]!;
  for (const prog of spec.programs) {
    const found = findProgram(prog, folder, env);
    if (!found) continue;
    const launch = launchCommand(found, spec.args);
    if (typeof launch === 'string') return { tool: name, found: true, path: found, error: launch };
    const r = await runProgram(launch.command, launch.args, {
      cwd: folder, timeoutMs: TOOLCHAIN_TIMEOUT_MS, keep: 'head', mergeStderr: true, maxBytes: 64 * 1024,
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
    });
    const version = firstLine(r.stdout);
    if (r.timedOut) return { tool: name, found: true, path: found, error: `${prog} ${spec.args.join(' ')} did not answer within ${TOOLCHAIN_TIMEOUT_MS / 1000} s.` };
    if (r.code !== 0) return { tool: name, found: true, path: found, version: version || null, error: `${prog} ${spec.args.join(' ')} exited with code ${r.code}.` };
    return { tool: name, found: true, path: found, version };
  }
  return { tool: name, found: false };
}

/** Versions, paths and home variables of the developer tools (REQ-SHELL-011). */
export async function handleToolchain(args: Record<string, unknown>, ctx: Ctx): Promise<ToolResult> {
  const all = Object.keys(TOOLCHAIN);
  let names = all;
  if (args.tools !== undefined) {
    if (!Array.isArray(args.tools) || !args.tools.every((t) => typeof t === 'string')) return fail('Refused: tools must be a list of tool names.');
    const unknown = (args.tools as string[]).filter((t) => !all.includes(t));
    if (unknown.length > 0) return fail(`Refused: unknown tool ${unknown.join(', ')}; known: ${all.join(', ')}.`);
    names = args.tools as string[];
  }
  const env = programEnv(process.env);
  const tools = await Promise.all(names.map((n) => probeTool(n, ctx.folder, env)));
  const win = process.platform === 'win32';
  const mvnw = path.join(ctx.folder, win ? 'mvnw.cmd' : 'mvnw');
  const gradlew = gradleCommand(ctx.folder, ctx.scopeRoot);
  const pathVar = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  return json({
    os: `${os.type()} ${os.release()} (${process.platform}, ${process.arch})`,
    folder: ctx.folder,
    tools,
    wrappers: {
      maven: fs.existsSync(mvnw) ? mvnw : null,
      gradle: path.isAbsolute(gradlew) ? gradlew : null,
    },
    env: Object.fromEntries(HOME_VARS.map((v) => [v, env[v] ?? null])),
    path: (pathVar ? env[pathVar] ?? '' : '').split(path.delimiter).filter(Boolean),
  });
}
