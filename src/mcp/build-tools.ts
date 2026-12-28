/**
 * The yolo build tools (BUILD-DOC). Client Gemini CLI installs run without
 * YOLO mode, so each node, npm, npx or mvn shell command asks for
 * confirmation; serving them as SpecShip MCP tools lets the developer trust
 * the specship server once.
 *
 * Five tools run project code (node_run, npx_run, npm_run, npm_test,
 * mvn_run); seven only read (npm_scripts and six npm queries). All of them
 * stay inside the project (REQ-BUILD-001), run with no shell and within time
 * and output limits (REQ-BUILD-002), and report failures as errors
 * (REQ-BUILD-003). The rules themselves live in src/build/policy.ts.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ToolDefinition, ToolResult } from './tools';
import { cmdSafeArgs, clampDepth, clampVersionLimit, decideConfigKey, decideMvnGoals, decideNodeArgs, decideNpmScript, decideNpxArgs, decideScriptCommands, findInstalledBin, isNpmPackageSpec, isNpmViewField, loadBuildRules, mavenCommand, redactConfigValue, scopeBuildPath, AUDIT_LEVELS, SCRIPT_REFUSED_WORDS, firstWord, type BuildRules, type Decision } from '../build/policy';
import { projectRepos } from '../git/policy';
import { runProgram, type RunResult } from '../exec/run';

const PREFER = 'Use this instead of running it in the shell — it needs no confirmation once SpecShip is trusted.';
const RUNS_CODE = 'Runs project code without a prompt once SpecShip is trusted.';

const PROJECT_PATH = {
  type: 'string',
  description: 'Folder to run in: the project root (default), one of its git worktrees, or a folder inside either, e.g. "web". Absolute or relative to the project root.',
} as const;
const STRINGS = (description: string) => ({ type: 'array', items: { type: 'string' }, description });

export const buildToolDefinitions: ToolDefinition[] = [
  {
    name: 'specship_yolo_node_run',
    description: `Run a Node.js script file in the project, e.g. ["scripts/build.mjs"] or ["--check", "src/a.js"]. Allowed options before the file: --check, -c, --test, --enable-source-maps, --no-warnings, --trace-warnings, --trace-uncaught. Code on the command line (-e, -p), preloads (--require, --import), --inspect, the REPL and --watch are refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { args: STRINGS('Options, then the script path, then the script\'s own arguments.'), projectPath: PROJECT_PATH }, required: ['args'] },
  },
  {
    name: 'specship_yolo_npx_run',
    description: `Run a binary installed in the project's node_modules/.bin through npx --no-install, e.g. ["tsc", "--noEmit"], ["prettier", "--check", "src/"], ["eslint", "src/"]. Never downloads a package. Dev servers and watchers are refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { args: STRINGS('The binary name, then its arguments.'), projectPath: PROJECT_PATH }, required: ['args'] },
  },
  {
    name: 'specship_yolo_npm_run',
    description: `Run an npm script defined in package.json (e.g. build, lint, typecheck, format) and return its output. Scripts that start servers or watchers (dev, start, serve, watch, preview, or a command running nodemon, a vite dev server or --watch) and scripts that publish are refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { script: { type: 'string', description: 'The script name, e.g. "build".' }, args: STRINGS('Extra arguments passed to the script after "--".'), projectPath: PROJECT_PATH }, required: ['script'] },
  },
  {
    name: 'specship_yolo_npm_test',
    description: `Run the project's npm test script once, in CI mode, optionally for one test file or pattern and with extra runner flags. Watch mode is refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { testPattern: { type: 'string', description: 'A test file name or pattern, passed to the test runner.' }, args: STRINGS('Extra flags for the test runner.'), projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_yolo_npm_scripts',
    description: `List the npm scripts in package.json with their commands, plus the package name, version, packageManager and engines, and which scripts specship_yolo_npm_run would refuse. Reads the file only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_yolo_mvn_run',
    description: `Run Maven goals in batch mode in a folder with a pom.xml, using the project's Maven wrapper when present, e.g. ["clean", "test"], ["test", "-Dtest=UserServiceTest"], ["package", "-DskipTests"], ["dependency:tree"]. Publishing (deploy, release:*), servers (spring-boot:run, quarkus:dev, jetty:run), local-repository purges and interactive goals are refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { goals: STRINGS('Maven goals and flags.'), projectPath: PROJECT_PATH }, required: ['goals'] },
  },
  {
    name: 'specship_yolo_npm_view',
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
    name: 'specship_yolo_npm_config_get',
    description: `Read one npm setting as the folder sees it: registry, @scope:registry, proxy, https-proxy, noproxy, strict-ssl, cafile, prefix, cache, fetch-timeout or fetch-retries. Credentials are never shown. Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { key: { type: 'string', description: 'The setting, e.g. "registry".' }, projectPath: PROJECT_PATH }, required: ['key'] },
  },
  {
    name: 'specship_yolo_npm_explain',
    description: `Explain why a package is installed: which dependencies require it (npm explain). Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { packageName: { type: 'string', description: 'The package, e.g. "semver".' }, projectPath: PROJECT_PATH }, required: ['packageName'] },
  },
  {
    name: 'specship_yolo_npm_ls',
    description: `List installed packages and versions (npm ls), direct dependencies by default, optionally one package and a depth up to 3. Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { packageName: { type: 'string', description: 'Only show this package in the tree.' }, depth: { type: 'number', description: 'Tree depth, 0 to 3 (default 0).' }, projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_yolo_npm_outdated',
    description: `Report dependencies with newer versions in the registry (npm outdated), as JSON. Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_yolo_npm_audit',
    description: `Report known vulnerabilities in the project's dependencies (npm audit, never audit fix), as JSON, keeping only those at or above level. Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: { level: { type: 'string', enum: [...AUDIT_LEVELS], description: 'Lowest severity to report (default "info").' }, projectPath: PROJECT_PATH },
    },
  },
];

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
  'specship_yolo_npx_run', 'specship_yolo_npm_run', 'specship_yolo_npm_test', 'specship_yolo_npm_scripts',
  'specship_yolo_npm_explain', 'specship_yolo_npm_ls', 'specship_yolo_npm_outdated', 'specship_yolo_npm_audit',
]);

/** Handle one build tool. `projectRoot` is the project the server serves. */
export async function handleBuildTool(toolName: string, args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const scope = await scopeBuildPath(projectRoot, args.projectPath);
  if (!scope.ok) return fail(scope.reason);
  const folder = scope.path;
  const repos = await projectRepos(projectRoot);
  const scopeRoot = [repos?.root, ...(repos?.worktrees ?? [])].find((r) => r && (folder === r || folder.startsWith(r + path.sep))) ?? folder;
  const rules = loadBuildRules(projectRoot);
  const ctx: Ctx = { folder, rules, scopeRoot };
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
    case 'specship_yolo_node_run': {
      const d = decideNodeArgs(args.args, folder);
      if (!d.allow) return fail(d.reason);
      const r = await runProgram(process.execPath, d.value, { cwd: folder, timeoutMs: rules.runMs, keep: 'tail', mergeStderr: true });
      return finished(`node ${d.value.join(' ')}`, r, 'The script finished with no output.');
    }
    case 'specship_yolo_npx_run': {
      const d = decideNpxArgs(args.args, (bin) => findInstalledBin(folder, ctx.scopeRoot, bin));
      if (!d.allow) return fail(d.reason);
      const r = await runNpm('npx', d.value, ctx, rules.runMs);
      return finished(`npx ${d.value.slice(1).join(' ')}`, r, 'The command finished with no output.');
    }
    case 'specship_yolo_npm_run': {
      const scripts = scriptsOf(pkg);
      const d = decideNpmScript(scripts, args.script, args.args ?? []);
      if (!d.allow) return fail(d.reason);
      const c = refused(decideScriptCommands(scripts, args.script as string));
      if (c) return c;
      const npmArgs = ['run', args.script as string, ...(d.value.length ? ['--', ...d.value] : [])];
      const r = await runNpm('npm', npmArgs, ctx, rules.runMs);
      return finished(`npm run ${args.script as string}`, r, 'The script finished with no output.');
    }
    case 'specship_yolo_npm_test': {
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
    case 'specship_yolo_npm_scripts': {
      const scripts = scriptsOf(pkg);
      const list = Object.entries(scripts).filter(([, v]) => typeof v === 'string').map(([name, command]) => {
        const byName = SCRIPT_REFUSED_WORDS.includes(firstWord(name)) ? `"${name}" starts a server or watcher.` : null;
        const byCommand = decideScriptCommands(scripts, name);
        const reason = byName ?? (byCommand.allow ? null : byCommand.reason.replace(/^Refused: /, ''));
        return { name, command, refusedByNpmRun: reason !== null, ...(reason ? { reason } : {}) };
      });
      return json({ folder, name: pkg.name, version: pkg.version, packageManager: pkg.packageManager, engines: pkg.engines, scripts: list });
    }
    case 'specship_yolo_mvn_run': {
      if (!fs.existsSync(path.join(folder, 'pom.xml'))) return fail(`There is no pom.xml in ${folder}.`);
      const d = decideMvnGoals(args.goals, folder);
      if (!d.allow) return fail(d.reason);
      const mvn = mavenCommand(folder);
      let r: RunResult;
      if (process.platform === 'win32') {
        // mvn.cmd / mvnw.cmd need cmd.exe: every argument must be inert there.
        if (!cmdSafeArgs(d.value) || /["%^&|<>]/.test(mvn)) {
          return fail('Refused: a Maven argument contains a character cmd.exe would read as syntax (& | < > ^ % " space or a line break).');
        }
        r = await runProgram('cmd.exe', ['/d', '/s', '/c', `""${mvn}" ${d.value.join(' ')}"`], {
          cwd: folder, timeoutMs: rules.mavenMs, keep: 'tail', mergeStderr: true, windowsVerbatimArguments: true,
        });
      } else {
        r = await runProgram(mvn, d.value, { cwd: folder, timeoutMs: rules.mavenMs, keep: 'tail', mergeStderr: true });
      }
      return finished(`mvn ${d.value.join(' ')}`, r, 'Maven finished with no output.');
    }
    case 'specship_yolo_npm_view': {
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
    case 'specship_yolo_npm_config_get': {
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
    case 'specship_yolo_npm_explain': {
      if (!isNpmPackageSpec(args.packageName)) return fail(`Refused: "${String(args.packageName)}" is not a valid npm package name.`);
      const r = await runNpm('npm', ['explain', args.packageName as string, '--json'], ctx, rules.localMs);
      if (typeof r === 'string') return fail(r);
      if (r.timedOut || r.code !== 0) return programFailure(`npm explain ${args.packageName as string}`, r);
      const data = parseJson(r);
      return data === null ? text(r.stdout.trim() || 'No dependency relationships found.') : json(data);
    }
    case 'specship_yolo_npm_ls': {
      if (args.packageName !== undefined && !isNpmPackageSpec(args.packageName)) return fail(`Refused: "${String(args.packageName)}" is not a valid npm package name.`);
      const depth = clampDepth(args.depth);
      const r = await runNpm('npm', ['ls', ...(args.packageName ? [args.packageName as string] : []), '--depth', String(depth), '--json'], ctx, rules.localMs);
      if (typeof r === 'string') return fail(r);
      // npm ls exits 1 when the tree has problems; the tree is still the answer.
      const data = parseJson(r);
      if (data === null || r.timedOut) return programFailure('npm ls', r);
      return json(data);
    }
    case 'specship_yolo_npm_outdated': {
      const r = await runNpm('npm', ['outdated', '--json'], ctx, rules.registryMs);
      if (typeof r === 'string') return fail(r);
      // npm outdated exits 1 when something is outdated: that is the report.
      const data = r.timedOut ? null : r.stdout.trim() === '' ? {} : parseJson(r);
      if (data === null) return programFailure('npm outdated', r);
      return json(data);
    }
    case 'specship_yolo_npm_audit': {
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
