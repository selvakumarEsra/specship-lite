/**
 * SpecShip's own CLI as MCP tools (CLITOOLS-DOC).
 *
 * The agent calls these instead of running `specship …` in the shell:
 *
 *   - typed tools for the lifecycle commands (REQ-CLITOOLS-001);
 *   - `specship_cli_run` for every other permitted command (REQ-CLITOOLS-002);
 *   - `specship_help`, which maps every CLI command to its tool (REQ-CLITOOLS-004).
 *
 * Commands only the developer may run have no route here at all
 * (REQ-CLITOOLS-003). Each tool runs the real CLI as a child process — no
 * shell, arguments as a list — so a tool does exactly what its command does.
 * The child carries SPECSHIP_AGENT_TOOL, so the CLI's own agent refusals
 * (G8) still hold if anything slipped past the allowlist.
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import type { ToolDefinition, ToolResult } from './tools';
import { runProgram, AGENT_TOOL_ENV } from '../exec/run';
import { ReadOnlySpecShipTools } from './readonly-tools';
import { normalizeToolArgs } from './tool-fit';

const TEN_MINUTES = 10 * 60_000;
const MAX_OUTPUT = 200 * 1024;

const PROJECT_PATH = { type: 'string', description: 'The project folder (default: the project the server serves).' } as const;
const NOT_SHELL = 'Use this instead of running specship in the shell.';

// ------------------------------------------------------------------ the CLI map

/** Commands only the developer may run, with the reason (REQ-CLITOOLS-003). Keys are `cmd` or `cmd sub`. */
export const CLI_DEVELOPER_ONLY: Readonly<Record<string, string>> = Object.freeze({
  approve: 'records the developer\'s approval (G8)',
  reject: 'records the developer\'s rejection (G8)',
  bypass: 'lets a commit past the guards (G8)',
  ship: 'pushes and opens the pull request: stage 12, after approval 2 (G9)',
  'workflow approve': 'records the developer\'s approval (G8)',
  'workflow reject': 'records the developer\'s rejection (G8)',
  'tools add': 'declares a command the agent may run; only the developer declares them (CMD-DOC)',
  'tools remove': 'changes the declared commands; only the developer does (CMD-DOC)',
  'services save': 'writes specship.config.json, a guard file (G7, G8)',
  install: 'changes the developer\'s machine',
  uninstall: 'changes the developer\'s machine',
  uninit: 'deletes the project\'s SpecShip data',
  init: 'sets SpecShip up in a project',
  update: 'changes the installed SpecShip',
  connect: 'stores connector credentials (G12)',
  'nexus connect': 'stores connector credentials (G12)',
  'jira configure': 'stores connector credentials (G12)',
  'telemetry configure': 'changes where usage events are sent',
  'telemetry collect': 'turns telemetry collection on or off; telemetry is the developer\'s to configure (COLLECT-DOC)',
  'telemetry emit': 'queues an event as if SpecShip had recorded it',
  'reflect apply': 'lands a learned proposal: the developer reviews and applies it (LEARN-DOC)',
  'reflect undo': 'reverts an applied proposal: the developer\'s review (LEARN-DOC)',
  'reflect dismiss': 'closes a proposal unreviewed: the developer\'s review (LEARN-DOC)',
  'memory remove': 'removes a memory rule the developer applied (LEARN-DOC)',
  'telemetry report': 'queues a run report as if the run had ended',
  confluence: 'publishes outside the project (G10)',
  jenkins: 'triggers a CI job (G10)',
  guard: 'is an internal hook',
  'spec-nudge': 'is an internal hook',
  'steer-nudge': 'is an internal hook',
  'search-intercept': 'is an internal hook',
  'telemetry hook': 'is an internal hook',
  serve: 'is the MCP server itself',
});

/** Commands an existing tool already covers. */
export const CLI_EXISTING_TOOL: Readonly<Record<string, string>> = Object.freeze({
  status: 'specship_status',
  spec: 'specship_spec',
  drifted: 'specship_drifted',
  callers: 'specship_callers',
  callees: 'specship_callees',
  impact: 'specship_impact',
  files: 'specship_files',
  query: 'specship_search',
});

interface RunRule {
  /** Allowed subcommands (the first argument); absent means any arguments. */
  subs?: readonly string[];
  /** Subcommands (or `*` for the command itself) that start in the background. */
  background?: readonly string[];
}

/** What `specship_cli_run` may run (REQ-CLITOOLS-002). */
export const CLI_RUN_ALLOWLIST: Readonly<Record<string, RunRule>> = Object.freeze({
  index: {}, maintainability: {}, fitness: {}, affected: {}, suppressions: {}, diagram: {},
  'domain-gaps': {}, pulse: {}, unlock: {}, cheatsheet: {}, 'starter-prompt': {},
  'plan-scope': {}, evidence: {}, stack: {}, baseline: {}, ingest: {}, reflect: {}, doctor: {},
  // BATCH-DOC REQ-BATCH-006: reads the agent's own session files; changes nothing.
  prompts: {},
  memory: { subs: ['capture', 'list'] },
  properties: { subs: ['harvest', 'prompt', 'ledger', 'check'] },
  knowledge: { subs: ['stale', 'check', 'proposals', 'apply', 'reject'] },
  workflow: {
    subs: ['list', 'runs', 'run', 'run-batch', 'resume', 'cancel', 'merge-queue', 'gc', 'purge'],
    background: ['run', 'run-batch', 'resume', 'merge-queue'],
  },
  build: { background: ['*'] },
  shell: { subs: ['report'] },
  tools: { subs: ['list'] },
  services: { subs: ['check'] },
  telemetry: { subs: ['status', 'preview', 'schemas'] },
  nexus: { subs: ['audit'] },
  sonar: { subs: ['gate'] },
  bitbucket: { subs: ['pr'] },
  jira: { subs: ['test'] },
});

interface TypedTool {
  command: string;
  /** The CLI arguments for the tool's inputs, or a refusal. */
  argv: (args: Record<string, unknown>) => string[] | string;
  /** The command takes --json. */
  json: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
const strList = (v: unknown): string[] | null =>
  v === undefined ? [] : Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;
const needs = (name: string): string => `Refused: ${name} is required.`;

/** The typed tools (REQ-CLITOOLS-001); `specship_help` is handled apart. */
export const CLI_TYPED: Readonly<Record<string, TypedTool>> = Object.freeze({
  specship_work: {
    command: 'work',
    json: true,
    argv: (a) => {
      const action = str(a.action) ?? 'status';
      if (action === 'status') return [];
      if (action === 'stage') return str(a.stage) ? ['stage', a.stage as string] : needs('stage');
      if (action === 'report') return ['report', ...(str(a.run) ? ['--run', a.run as string] : [])];
      if (action === 'reset') return ['reset'];
      return `Refused: action must be status, stage, report or reset.`;
    },
  },
  specship_start: { command: 'start', json: false, argv: (a) => (str(a.ticket) ? [a.ticket as string] : needs('ticket')) },
  specship_sync: { command: 'sync', json: false, argv: (a) => (str(a.path) ? [a.path as string] : []) },
  specship_lint: {
    command: 'lint',
    json: true,
    argv: (a) => {
      const p = strList(a.paths);
      return p === null ? 'Refused: paths must be a list of strings.' : p;
    },
  },
  specship_ready: { command: 'ready', json: false, argv: (a) => (str(a.specId) ? [a.specId as string] : needs('specId')) },
  specship_postcheck: { command: 'postcheck', json: true, argv: (a) => (str(a.specId) ? [a.specId as string] : needs('specId')) },
  specship_check: { command: 'check', json: true, argv: (a) => (str(a.path) ? [a.path as string] : []) },
  specship_coverage: { command: 'coverage', json: true, argv: (a) => (str(a.spec) ? [a.spec as string] : []) },
  specship_verify: {
    command: 'verify',
    json: true,
    argv: (a) => (str(a.report) ? ['--report', a.report as string] : needs('report')),
  },
});

/** Every top-level command's route, for help and its completeness test (REQ-CLITOOLS-004). */
export type CliRoute =
  | { kind: 'typed'; tool: string }
  | { kind: 'runner'; subs?: readonly string[] }
  | { kind: 'existing'; tool: string }
  | { kind: 'cli-only'; reason: string };

export function cliRoute(command: string): CliRoute | null {
  if (command === 'help') return { kind: 'typed', tool: 'specship_help' };
  const typed = Object.entries(CLI_TYPED).find(([, t]) => t.command === command);
  if (typed) return { kind: 'typed', tool: typed[0] };
  if (CLI_EXISTING_TOOL[command]) return { kind: 'existing', tool: CLI_EXISTING_TOOL[command]! };
  if (CLI_RUN_ALLOWLIST[command]) return { kind: 'runner', subs: CLI_RUN_ALLOWLIST[command]!.subs };
  if (CLI_DEVELOPER_ONLY[command]) return { kind: 'cli-only', reason: CLI_DEVELOPER_ONLY[command]! };
  return null;
}

// ------------------------------------------------------------------ decisions

export type CliDecision =
  | { allow: true; argv: string[]; background: boolean }
  | { allow: false; reason: string };

const developerOnly = (key: string): CliDecision => ({
  allow: false,
  reason: `Refused: \`specship ${key}\` is the developer's alone: it ${CLI_DEVELOPER_ONLY[key]}. Ask the developer to run it in their own terminal. Call specship_help for the commands the agent may run.`,
});

/** Decide one `specship_cli_run` call (REQ-CLITOOLS-002/003). */
export function decideCliRun(command: unknown, args: unknown): CliDecision {
  if (typeof command !== 'string' || command.trim() === '') {
    return { allow: false, reason: 'Refused: specship_cli_run needs a command. Example: specship_cli_run {command: "properties", args: ["ledger", "REQ-X-001", "--write"]}.' };
  }
  const list = strList(args);
  if (list === null) return { allow: false, reason: 'Refused: args must be a list of strings.' };
  const sub = list[0];
  // The subcommand is the first positional, wherever the flags put it.
  const first = positionals(list)[0];
  for (const x of [sub, first]) {
    if (x !== undefined && CLI_DEVELOPER_ONLY[`${command} ${x}`]) return developerOnly(`${command} ${x}`);
  }
  if (CLI_DEVELOPER_ONLY[command]) return developerOnly(command);
  const typed = Object.entries(CLI_TYPED).find(([, t]) => t.command === command);
  if (typed || command === 'help') {
    return { allow: false, reason: `Refused: \`specship ${command}\` has its own tool — call ${typed ? typed[0] : 'specship_help'}.` };
  }
  if (CLI_EXISTING_TOOL[command]) {
    return { allow: false, reason: `Refused: \`specship ${command}\` is covered by ${CLI_EXISTING_TOOL[command]} — call that instead.` };
  }
  const rule = CLI_RUN_ALLOWLIST[command];
  if (!rule) {
    return { allow: false, reason: `Refused: \`specship ${command}\` is not a command the agent may run. Call specship_help for the commands and their tools.` };
  }
  if (rule.subs) {
    if (sub === undefined || sub.startsWith('-')) {
      return { allow: false, reason: `Refused: \`specship ${command}\` needs its subcommand first: ${rule.subs.join(', ')}.` };
    }
    if (!rule.subs.includes(sub)) {
      return { allow: false, reason: `Refused: \`specship ${command} ${sub}\` is not allowed for the agent; allowed: ${rule.subs.join(', ')}.` };
    }
  }
  const background = (rule.background ?? []).some((b) => b === '*' || b === sub);
  return { allow: true, argv: [command, ...list], background };
}

// ------------------------------------------------------------------ running

/** The CLI entry point: dist/bin/specship.js of this package. */
export function specshipCliPath(): string {
  return path.resolve(__dirname, '..', '..', 'dist', 'bin', 'specship.js');
}

/** The child's environment: marked as an agent's tool call, no colour, the developer's own CI setting. */
function cliEnv(): NodeJS.ProcessEnv {
  return { [AGENT_TOOL_ENV]: '1', CI: process.env.CI ?? '', NO_COLOR: '1', FORCE_COLOR: '0' };
}

/** Drop colour and cursor escape codes, and keep only the last state of a line redrawn with \r. */
export function stripTerminalCodes(text: string): string {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
  return plain.split('\n').map((l) => l.split('\r').filter((seg) => seg !== '').pop() ?? '').join('\n');
}

export interface CliRun {
  code: number;
  output: string;
  timedOut: boolean;
  truncated: boolean;
}

/** Run the CLI once and wait (10 minute limit, output cut at 200 KB). */
export async function runCli(argv: string[], cwd: string, timeoutMs = TEN_MINUTES, input?: string, entry = specshipCliPath()): Promise<CliRun> {
  const r = await runProgram(process.execPath, [entry, ...argv], {
    cwd, timeoutMs, maxBytes: MAX_OUTPUT, keep: 'tail', mergeStderr: true, env: cliEnv(), input,
  });
  return { code: r.code, output: stripTerminalCodes(r.stdout), timedOut: r.timedOut, truncated: r.truncated };
}

/** The newest workflow run created at or after `sinceMs`, by polling `workflow runs --json`. */
async function newRunId(cwd: string, sinceMs: number, waitMs: number, exited: () => boolean = () => false): Promise<{ id: string; status: string } | null> {
  const until = Date.now() + waitMs;
  let lastLook = false;
  for (;;) {
    const r = await runCli(['workflow', 'runs', '--json'], cwd, 30_000);
    try {
      const runs = JSON.parse(r.output) as Array<{ id: string; status: string; createdAt: number }>;
      const fresh = runs.filter((x) => x.createdAt >= sinceMs - 1000).sort((a, b) => b.createdAt - a.createdAt)[0];
      if (fresh) return { id: fresh.id, status: fresh.status };
    } catch {
      /* not ready */
    }
    if (Date.now() >= until) return null;
    if (exited()) {
      // One last look: a run that finished fast was still recorded.
      if (lastLook) return null;
      lastLook = true;
      continue;
    }
    await new Promise((res) => setTimeout(res, 300));
  }
}

/** Start the CLI in the background with its output in a log file; return the run id when one appears. */
async function startInBackground(argv: string[], cwd: string): Promise<ToolResult> {
  const dir = path.join(cwd, '.specship', 'cli-runs');
  fs.mkdirSync(dir, { recursive: true });
  const started = Date.now();
  const log = path.join(dir, `${new Date(started).toISOString().replace(/[:.]/g, '-')}-${argv.slice(0, 2).join('-')}.log`);
  const fd = fs.openSync(log, 'a');
  const child = spawn(process.execPath, [specshipCliPath(), ...argv], {
    cwd, env: { ...process.env, ...cliEnv() }, detached: true, stdio: ['ignore', fd, fd], windowsHide: true,
  });
  let exit: number | null = null;
  child.on('exit', (code) => { exit = code ?? 1; });
  child.on('error', () => { exit = 127; });
  child.unref();
  fs.closeSync(fd);
  const run = await newRunId(cwd, started, 5_000, () => exit !== null);
  // Refused or failed at once (no approval, unknown spec): say so with its output.
  if (!run && exit !== null && exit !== 0) {
    const out = stripTerminalCodes(fs.readFileSync(log, 'utf-8')).trimEnd();
    return fail(`specship ${argv.join(' ')} failed with exit code ${exit}.\n${out}`);
  }
  return json({
    started: `specship ${argv.join(' ')}`,
    pid: child.pid,
    runId: run?.id ?? null,
    status: run?.status ?? 'starting',
    log: path.relative(cwd, log),
    follow: ['specship_work {}', 'specship_cli_run {command: "workflow", args: ["runs"]}'],
  });
}

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const fail = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }], isError: true });
// No indentation: an indented report is several times as many lines for the model to page (REQ-TOOLFIT-003).
const json = (v: unknown): ToolResult => text(JSON.stringify(v));

/** A finished CLI run as a tool result: parsed JSON when the command printed JSON. */
export function cliResult(label: string, r: CliRun, report = false): ToolResult {
  const out = r.truncated ? `[output cut: showing the last 200 KB]\n${r.output}` : r.output;
  if (r.timedOut) return fail(`specship ${label} was stopped after 10 minutes, its time limit.\n${out}`.trimEnd());
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.output);
  } catch {
    parsed = undefined;
  }
  const body = parsed !== undefined ? JSON.stringify({ exitCode: r.code, result: parsed }) : `exit code ${r.code}\n${out.trimEnd()}`;
  // A report that holds findings is the tool's answer, not a failed call (REQ-TOOLFIT-003).
  if (report && !r.timedOut && (parsed !== undefined || /^READY=(yes|no)\b/.test(r.output))) {
    return text(parsed !== undefined ? body : out.trimEnd());
  }
  return r.code === 0 ? text(body) : fail(`specship ${label} failed with exit code ${r.code}.\n${body}`);
}

// ------------------------------------------------------------------ help

let commandListCache: Array<{ name: string; description: string }> | null = null;

/** The CLI's top-level commands with their one-line descriptions, from `specship --help`. */
export async function cliCommands(cwd: string): Promise<Array<{ name: string; description: string }>> {
  if (commandListCache) return commandListCache;
  const r = await runCli(['--help'], cwd, 60_000);
  const lines = r.output.split(/\r?\n/);
  const start = lines.findIndex((l) => /^Commands:/.test(l));
  const out: Array<{ name: string; description: string }> = [];
  for (const line of lines.slice(start + 1)) {
    const m = /^ {2}([a-z][\w-]*)(?:\|[\w-]+)?(?: [^ ].*?)?\s{2,}(.*)$/.exec(line);
    if (m) out.push({ name: m[1]!, description: m[2]!.trim() });
    else if (/^\s{4,}\S/.test(line) && out.length) out[out.length - 1]!.description += ` ${line.trim()}`;
  }
  commandListCache = out;
  return out;
}

function routeCall(command: string, route: CliRoute): string {
  switch (route.kind) {
    case 'typed': return `${route.tool} {…}`;
    case 'existing': return `${route.tool} {…}`;
    case 'runner': return `specship_cli_run {command: "${command}", args: [${route.subs ? `"<${route.subs.join('|')}>", …` : '…'}]}`;
    case 'cli-only': return '';
  }
}

/** Edit distance between two names (insert, delete, substitute). */
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/** The three names closest to `name`: a prefix or substring match first, then the smallest edit distance. */
export function closest(name: string, names: readonly string[]): string[] {
  const score = (n: string): number => (n.startsWith(name) || name.startsWith(n) ? 0 : n.includes(name) || name.includes(n) ? 1 : 2 + editDistance(name, n));
  return [...names].sort((x, y) => score(x) - score(y) || x.localeCompare(y)).slice(0, 3);
}

/** `specship_help` (REQ-CLITOOLS-004). */
export async function cliHelp(command: string | undefined, cwd: string): Promise<ToolResult> {
  const commands = await cliCommands(cwd);
  if (!command) {
    // One line per command, and no more than fits in one result (REQ-TOOLFIT-003).
    const brief = (d: string): string => (d.length > 70 ? `${d.slice(0, 69).trimEnd()}…` : d);
    const mine: string[] = [];
    const theirs: string[] = [];
    for (const c of commands) {
      const route = cliRoute(c.name);
      if (!route) mine.push(`${c.name}: ${brief(c.description)} (no tool)`);
      else if (route.kind === 'cli-only') theirs.push(`${c.name}: ${route.reason}`);
      else mine.push(`${c.name}: ${brief(c.description)} | call: ${routeCall(c.name, route)}`);
    }
    const subs = Object.entries(CLI_DEVELOPER_ONLY).filter(([k]) => k.includes(' ')).map(([k]) => k);
    return text([
      'Commands you run, each with its tool call (specship_help {command} gives the full usage):',
      ...mine,
      '',
      "The developer's alone, in their own terminal:",
      ...theirs,
      ...(subs.length ? [`Subcommands that are the developer's alone: ${subs.join(', ')}.`] : []),
    ].join('\n'));
  }
  if (!commands.some((c) => c.name === command)) {
    const close = closest(command, commands.map((c) => c.name));
    return fail(`There is no \`specship ${command}\` command.${close.length ? ` Closest: ${close.join(', ')}.` : ''} Call specship_help {} for the list.`);
  }
  const route = cliRoute(command)!;
  const usage = await runCli(['help', command], cwd, 60_000);
  return json({
    command,
    usage: usage.output.trimEnd(),
    route: route.kind,
    ...(route.kind === 'cli-only' ? { reason: route.reason, note: 'The developer runs it in their own terminal.' } : { call: routeCall(command, route) }),
    ...(route.kind === 'runner' && route.subs ? { allowedSubcommands: route.subs } : {}),
  });
}

// ------------------------------------------------------------------ definitions

export const CLI_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'specship_help',
    description: `List every specship CLI command with the MCP tool that runs it (or why it is the developer's alone); with a command, its full usage and the exact tool call. ${NOT_SHELL}`,
    inputSchema: { type: 'object', properties: { command: { type: 'string', description: 'A command name, e.g. "properties".' } } },
  },
  {
    name: 'specship_work',
    description: `The work state (specship work): status (default) — ticket, state, stage, approvals, pull request; "stage" moves to a named stage; "report" prints a build run's report; "reset" returns to idle. ${NOT_SHELL}`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'stage', 'report', 'reset'], description: 'status (default), stage, report or reset.' },
        stage: { type: 'string', description: 'For action "stage": the stage name.' },
        run: { type: 'string', description: 'For action "report": the build run id (default: the active run).' },
        projectPath: PROJECT_PATH,
      },
    },
  },
  {
    name: 'specship_start',
    description: `Stage 1 (specship start): open a ticket — a Jira key or a one-line description — into the work state, moving it to speccing. ${NOT_SHELL}`,
    inputSchema: { type: 'object', properties: { ticket: { type: 'string', description: 'A Jira key (PROJ-123) or a description.' }, projectPath: PROJECT_PATH }, required: ['ticket'] },
  },
  {
    name: 'specship_sync',
    description: `Sync the index and the spec links with the files changed since the last sync (specship sync). Run it after editing specs or code. ${NOT_SHELL}`,
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'A folder inside the project (default: the whole project).' }, projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_lint',
    description: `Lint spec files (specship lint --json): missing id markers, criteria, link blocks, property ledgers, and the depth contract (intent, rules, data, examples). Each finding carries a hint (how to fix it) and sometimes a question to ask the developer; the report gives a depth score. Fails when any finding is an error. ${NOT_SHELL}`,
    inputSchema: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: 'Spec files (default: all under specs/).' }, projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_ready',
    description: `Check a requirement is ready to implement: the first line is READY=yes or READY=no, then the evidence plan, the cases to test and the values to confirm (specship ready). ${NOT_SHELL}`,
    inputSchema: { type: 'object', properties: { specId: { type: 'string', description: 'e.g. REQ-PAY-031' }, projectPath: PROJECT_PATH }, required: ['specId'] },
  },
  {
    name: 'specship_postcheck',
    description: `Mechanically check an implemented requirement: verifies coverage, links and tests (specship postcheck --json). ${NOT_SHELL}`,
    inputSchema: { type: 'object', properties: { specId: { type: 'string', description: 'e.g. REQ-PAY-031' }, projectPath: PROJECT_PATH }, required: ['specId'] },
  },
  {
    name: 'specship_check',
    description: `Run the enforcement gate (specship check --json): drift, fitness, maintainability and the enabled checks. ${NOT_SHELL}`,
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'A folder inside the project (default: the whole project).' }, projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_coverage',
    description: `Spec test coverage per requirement and criterion (specship coverage --json). ${NOT_SHELL}`,
    inputSchema: { type: 'object', properties: { spec: { type: 'string', description: 'A spec or requirement id (default: all).' }, projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_verify',
    description: `Ingest a test report — JUnit XML, vitest JSON or go test -json — into the spec links (specship verify --report). ${NOT_SHELL}`,
    inputSchema: { type: 'object', properties: { report: { type: 'string', description: 'The report file, inside the project.' }, projectPath: PROJECT_PATH }, required: ['report'] },
  },
  {
    name: 'specship_cli_run',
    description: `Run any other permitted specship command with its arguments, e.g. {command: "properties", args: ["ledger", "REQ-X-001", "--write"]} or {command: "workflow", args: ["run", "spec-implement", "--input", "SPEC_ID=REQ-X-001"]}. "input" goes to stdin (reflect --capture). Long runs (workflow run/resume/run-batch/merge-queue, build) start in the background and return the run id. Approvals, shipping, installs and credentials are the developer's alone. Call specship_help for the list. ${NOT_SHELL}`,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command, e.g. "properties".' },
        args: { type: 'array', items: { type: 'string' }, description: 'Its arguments, subcommand first.' },
        input: { type: 'string', description: 'Text for the command\'s stdin, e.g. the routine for reflect --capture.' },
        projectPath: PROJECT_PATH,
      },
      required: ['command'],
    },
  },
];

export const CLI_TOOL_NAMES: readonly string[] = CLI_TOOL_DEFINITIONS.map((t) => t.name);

/** The tools that only read (trusted without asking, REQ-CLITOOLS-005). */
export const CLI_READ_TOOLS: readonly string[] = Object.freeze(
  CLI_TOOL_NAMES.filter((n) => ReadOnlySpecShipTools.includes(n)),
);

/** Tools whose command prints a report; findings in it are not a failed call (REQ-TOOLFIT-003). */
const REPORT_TOOLS = new Set(['specship_lint', 'specship_ready', 'specship_postcheck', 'specship_check', 'specship_coverage', 'specship_verify']);

/** The project folder for a call: `projectPath` inside the served project, else the project. */
export function projectFolder(projectRoot: string, projectPath: unknown): string | ToolResult {
  if (projectPath === undefined || projectPath === '') return projectRoot;
  if (typeof projectPath !== 'string') return fail('Refused: projectPath must be a string.');
  const real = (x: string): string | null => {
    try {
      return fs.realpathSync.native(x);
    } catch {
      return null;
    }
  };
  // The same folder is written many ways (a link, /var and /private/var, a Windows
  // short name): compare where the two paths lead (REQ-TOOLFIT-002).
  const root = real(projectRoot) ?? path.resolve(projectRoot);
  const p = real(path.resolve(projectRoot, projectPath));
  if (p === null) return fail(`Refused: ${projectPath} does not exist. Leave projectPath out to use the project ${projectRoot}.`);
  const rel = path.relative(root, p);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return fail(`Refused: ${projectPath} is outside the project ${projectRoot}. Leave projectPath out to use the project.`);
  }
  return p;
}

/** Handle one CLI tool. */
export async function handleCliTool(toolName: string, rawArgs: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const args = normalizeToolArgs(toolName, rawArgs);
  const cwd = projectFolder(projectRoot, args.projectPath);
  if (typeof cwd !== 'string') return cwd;
  if (toolName === 'specship_help') return cliHelp(str(args.command), cwd);
  if (toolName === 'specship_cli_run') {
    // `help` asked through the runner is still a question about a command (REQ-TOOLFIT-001).
    if (args.command === 'help') {
      const about = Array.isArray(args.args) && typeof args.args[0] === 'string' ? (args.args[0] as string) : undefined;
      return cliHelp(about, cwd);
    }
    const d = decideCliRun(args.command, args.args);
    if (!d.allow) return fail(d.reason);
    if (args.input !== undefined && typeof args.input !== 'string') return fail('Refused: input must be a string.');
    if (d.background) {
      if (args.input !== undefined) return fail('Refused: a command that starts in the background takes no input.');
      return startInBackground(d.argv, cwd);
    }
    return cliResult(d.argv.join(' '), await runCli(d.argv, cwd, TEN_MINUTES, args.input as string | undefined));
  }
  const t = CLI_TYPED[toolName];
  if (!t) return fail(`Unknown CLI tool: ${toolName}`);
  // An input is a value, never an option: `--path=/elsewhere` must not reach the CLI as one.
  for (const [k, v] of Object.entries(args)) {
    if (k === 'projectPath') continue;
    for (const x of Array.isArray(v) ? v : [v]) {
      if (typeof x === 'string' && x.trimStart().startsWith('-')) return fail(`Refused: ${k} "${x}" looks like an option; inputs are values.`);
    }
  }
  const argv = t.argv(args);
  if (typeof argv === 'string') return fail(argv);
  if (toolName === 'specship_verify') {
    const report = path.resolve(cwd, argv[1]!);
    const rel = path.relative(projectRoot, report);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return fail(`Refused: the report ${argv[1]} is outside the project ${projectRoot}.`);
  }
  const full = [t.command, ...argv, ...(t.json ? ['--json'] : [])];
  return cliResult(full.join(' '), await runCli(full, cwd), REPORT_TOOLS.has(toolName));
}

// ------------------------------------------------------------------ shell redirect

/** Flags that take a value, dropped with it when reading positionals. */
const VALUE_FLAGS = new Set(['-p', '--path', '--run', '--report', '--spec', '--base', '--since', '--run-id', '--commit', '--enable-gate', '--mutation-report', '--title', '--lane', '--input', '--reason', '--agent', '--target']);

function positionals(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (VALUE_FLAGS.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    out.push(a);
  }
  return out;
}

function flagValue(args: readonly string[], ...names: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    for (const n of names) {
      if (a === n && i + 1 < args.length) return args[i + 1];
      if (a.startsWith(`${n}=`)) return a.slice(n.length + 1);
    }
  }
  return undefined;
}

/** `{a: "x", b: ["y"]}` — the call syntax the tool descriptions use. */
function callArgs(o: Record<string, string | string[] | undefined>): string {
  const parts = Object.entries(o)
    .filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(', ')}]` : JSON.stringify(v)}`);
  return parts.length ? `{${parts.join(', ')}}` : '{}';
}

/** The typed tool call for a `specship <command> …` line. */
function typedCall(command: string, args: readonly string[]): string {
  const pos = positionals(args);
  switch (command) {
    case 'help': return `specship_help ${callArgs({ command: pos[0] })}`;
    case 'work': {
      const action = pos[0];
      if (action === 'stage') return `specship_work ${callArgs({ action, stage: pos[1] })}`;
      if (action === 'report') return `specship_work ${callArgs({ action, run: flagValue(args, '--run') })}`;
      if (action === 'reset') return `specship_work {action: "reset"}`;
      return 'specship_work {}';
    }
    case 'start': return `specship_start ${callArgs({ ticket: pos.join(' ') || undefined })}`;
    case 'sync': return `specship_sync ${callArgs({ path: pos[0] })}`;
    case 'lint': return `specship_lint ${callArgs({ paths: pos })}`;
    case 'ready': return `specship_ready ${callArgs({ specId: pos[0] })}`;
    case 'postcheck': return `specship_postcheck ${callArgs({ specId: pos[0] })}`;
    case 'check': return `specship_check ${callArgs({ path: pos[0] })}`;
    case 'coverage': return `specship_coverage ${callArgs({ spec: pos[0] })}`;
    case 'verify': return `specship_verify ${callArgs({ report: flagValue(args, '--report') })}`;
    default: return '';
  }
}

/**
 * The deny message for `specship …` in the agent's shell, naming the tool
 * call for that exact line; null when the line is not one a tool covers
 * (developer-only commands keep their own behaviour, REQ-CLITOOLS-005).
 * `tokens` start with `specship`.
 */
export function cliShellRedirect(tokens: readonly string[]): string | null {
  const command = tokens[1];
  if (!command || command.startsWith('-')) return null;
  const rest = tokens.slice(2);
  const route = cliRoute(command);
  if (!route || route.kind === 'cli-only') return null;
  let call: string;
  if (route.kind === 'typed') call = typedCall(command, rest);
  else if (route.kind === 'existing') call = `${route.tool} {…} (see its description for the inputs)`;
  else {
    const d = decideCliRun(command, rest);
    if (!d.allow) return null;
    call = `specship_cli_run ${callArgs({ command, args: [...rest] })}`;
  }
  return `SpecShip has a tool for this, so the shell is not used for it. Call ${call}. Do not retry this command in the shell; if the tool cannot do what is needed, ask the developer to run it.`;
}
