/**
 * The god service tools (SVC-DOC). Client Gemini CLI installs run without
 * YOLO mode, so starting a backend or frontend, calling it, or reading a
 * container's logs asks for confirmation each time; serving these as SpecShip
 * MCP tools lets the developer trust the specship server once.
 *
 * Services are found for any language (src/services/detect.ts), declared or
 * overridden in `specship.config.json` (src/services/policy.ts), and run,
 * watched and stopped by src/services/manager.ts. Every path stays inside the
 * project (REQ-SVC-001).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import type { ToolDefinition, ToolResult } from './tools';
import { isInside, scopeBuildPath } from '../build/policy';
import { projectRepos, repoOf } from '../git/policy';
import { checkService, writePlanFile, type CheckedService } from '../services/preflight';
import { runProgram, type RunResult } from '../exec/run';
import { detectServices, fsTree, planService, type ServicePlan } from '../services/detect';
import {
  clampDockerTail, clampInt, clampLogLines, COMPOSE_FILES, decideComposeArgs, decideServiceCommand, isContainerName,
  loadServiceRules, rankBundleFiles, SERVICE_ID, startOrder, type BundleFile, type ServiceRules,
} from '../services/policy';
import { findPortOwner, portAccepts, processCommandLine, logFile, readRecords, runningRecord, serviceStatus, startService, stopService, tailLines, type StartOutcome } from '../services/manager';
import { decideHttpTarget, HTTP_METHODS, sendRequest } from '../services/http';
import { alignProxyPorts, findProxyConfig, findProxyTargets } from '../services/proxy';
import { comparePixels, decodePng, differenceImage, encodePng, PngError, type Image } from '../services/png';

const PREFER = 'Use this instead of running it in the shell — it needs no confirmation once SpecShip is trusted.';
const RUNS_CODE = 'Runs project code without a prompt once SpecShip is trusted.';

const PROJECT_PATH = {
  type: 'string',
  description: 'Folder to act in: the project root (default), one of its git worktrees, or a folder inside either. Absolute or relative to the project root.',
} as const;
const ID = { type: 'string', description: 'A service id from specship_god_service_detect, e.g. "backend".' } as const;

export const serviceToolDefinitions: ToolDefinition[] = [
  {
    name: 'specship_god_service_detect',
    description: `List the runnable services in the project — Spring Boot, Quarkus, Go, Rust, Django, FastAPI, Flask, ASP.NET Core, Node backends, Angular, Next.js, Vite, Create React App — and those declared in specship.config.json, with how each would start: command, port, health address and dependencies. Also checks each one on this machine before you start it (program installed, Java runtime, node_modules, port free, Maven sibling modules installed) and lists the problems with their fix; call it first when a start fails. Writes only SpecShip's own .specship/services-plan.json. ${PREFER}`,
    inputSchema: { type: 'object', properties: { projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_god_service_start',
    description: `Start a local service and wait until it is ready, returning its URL, or fail with the end of its log. Pass an id from specship_god_service_detect, no id to start the whole stack in dependency order, or your own command (a list of arguments, no shell) with a new id and a port. Services run until stopped or until the SpecShip server exits. A port used by another program is refused. ${RUNS_CODE} ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The service to start; omit to start every service.' },
        port: { type: 'number', description: 'Run on this port instead of the planned one.' },
        command: { type: 'array', items: { type: 'string' }, description: 'Your own start command, e.g. ["node", "mock/server.js"]. Needs a new id and a port.' },
        health: { type: 'string', description: 'With command: the health path, e.g. "/health" (default "/").' },
        env: { type: 'object', description: 'Extra environment variables, names to string values.' },
        timeoutSeconds: { type: 'number', description: 'How long to wait for the service to be ready (5 to 1800).' },
        projectPath: PROJECT_PATH,
      },
    },
  },
  {
    name: 'specship_god_service_stop',
    description: `Stop a service SpecShip started, and every process it started; no id stops them all, in reverse start order. Never stops a program SpecShip did not start. ${PREFER}`,
    inputSchema: { type: 'object', properties: { id: ID, projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_god_service_restart',
    description: `Stop and start a service again (or the whole stack without an id) and wait until it is ready. ${RUNS_CODE} ${PREFER}`,
    inputSchema: { type: 'object', properties: { id: ID, port: { type: 'number', description: 'Run on this port.' }, projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_god_service_status',
    description: `List every known service as running, stopped or crashed, with port, process id and log file. ${PREFER}`,
    inputSchema: { type: 'object', properties: { projectPath: PROJECT_PATH } },
  },
  {
    name: 'specship_god_service_logs',
    description: `Return the last lines of a service's log (default 100, at most 2000). ${PREFER}`,
    inputSchema: { type: 'object', properties: { id: ID, lines: { type: 'number', description: 'Lines to return, 1 to 2000 (default 100).' }, projectPath: PROJECT_PATH }, required: ['id'] },
  },
  {
    name: 'specship_god_http_request',
    description: `Send one HTTP request to a local service (localhost, 127.0.0.1, ::1) or a host the developer allowed in specship.config.json, and return status, headers, time taken and body (JSON when it is JSON, cut at 24 KB unless the developer set another size). A graphql input sends a GraphQL query as a JSON POST. Redirects are not followed. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'e.g. "http://localhost:8080/actuator/health".' },
        method: { type: 'string', enum: [...HTTP_METHODS], description: 'Default GET (POST with graphql).' },
        headers: { type: 'object', description: 'Request headers, names to string values.' },
        body: { type: 'string', description: 'The request body: text sent as given (set Content-Type in headers), or a JSON object sent as JSON.' },
        graphql: { type: 'object', description: 'A GraphQL request: { "query": "...", "variables": { ... } }, sent as a JSON POST.' },
        insecure: { type: 'boolean', description: 'Skip TLS certificate checks (allowed hosts only).' },
      },
      required: ['url'],
    },
  },
  {
    name: 'specship_god_proxy_check',
    description: `Check a frontend's dev-server proxy (vite.config.* or proxy.conf.json) against the backend port: lists each route targeting localhost and whether its port matches. align: true rewrites only the mismatched port numbers in that file; probe: true sends one request through each route on the running frontend. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The frontend service id (default: the only frontend).' },
        targetPort: { type: 'number', description: 'The backend port to compare with (default: the backend\'s port).' },
        align: { type: 'boolean', description: 'Rewrite the mismatched localhost port numbers in the proxy file.' },
        probe: { type: 'boolean', description: 'Send one GET through each localhost route on the running frontend.' },
        projectPath: PROJECT_PATH,
      },
    },
  },
  {
    name: 'specship_god_docker_status',
    description: `List Docker containers (running, or all with all: true) with name, image, state, ports and status. Read-only. ${PREFER}`,
    inputSchema: { type: 'object', properties: { all: { type: 'boolean', description: 'Include stopped containers.' } } },
  },
  {
    name: 'specship_god_docker_logs',
    description: `Return the last lines of one Docker container's log (default 100, at most 1000). Read-only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: { container: { type: 'string', description: 'Container name or id.' }, tail: { type: 'number', description: 'Lines to return, 1 to 1000 (default 100).' }, timestamps: { type: 'boolean', description: 'Prefix each line with its time.' } },
      required: ['container'],
    },
  },
  {
    name: 'specship_god_docker_compose',
    description: `Run docker compose up (always detached), down (never removing volumes or images), restart or status for a compose file in the project. ${RUNS_CODE} ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['up', 'down', 'restart', 'status'], description: 'What to do with the compose file.' },
        file: { type: 'string', description: 'Compose file in the folder (default: compose.yaml, compose.yml, docker-compose.yaml or docker-compose.yml).' },
        projectPath: PROJECT_PATH,
      },
      required: ['action'],
    },
  },
  {
    name: 'specship_god_bundle_size',
    description: `List the ten largest built frontend scripts and styles (dist or build) by gzip size, with totals, marking files over the budget (default 500 KB compressed). Reads files only. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'A frontend service id; its folder is used.' },
        outDir: { type: 'string', description: 'The build output folder (default dist, else build).' },
        budgetKb: { type: 'number', description: 'Compressed size in KB above which a file is over budget (default from specship.config.json, else 500).' },
        projectPath: PROJECT_PATH,
      },
    },
  },
  {
    name: 'specship_god_visual_diff',
    description: `Compare two PNG screenshots in the project pixel by pixel. Passes when at most threshold percent of pixels differ (default 0.1); otherwise writes a difference image with the differing pixels in red. ${PREFER}`,
    inputSchema: {
      type: 'object',
      properties: {
        before: { type: 'string', description: 'The reference PNG.' },
        after: { type: 'string', description: 'The PNG to compare.' },
        threshold: { type: 'number', description: 'Percent of pixels allowed to differ (default 0.1).' },
        tolerance: { type: 'number', description: 'Per-channel difference ignored, 0 to 255 (default 0).' },
        diffPath: { type: 'string', description: 'Where to write the difference image (default: next to after, .diff.png).' },
        projectPath: PROJECT_PATH,
      },
      required: ['before', 'after'],
    },
  },
];

// REQ-SHELL-011: which program holds a port.
serviceToolDefinitions.push({
  name: 'specship_god_port_info',
  description: 'Report whether a local port is in use and by which process: its process id, command line, and the service id when SpecShip started it. Replaces netstat -ano | findstr, lsof -i and Get-NetTCPConnection. Read-only; it never stops anything. Use this instead of running it in the shell — it needs no confirmation once SpecShip is trusted.',
  inputSchema: { type: 'object', properties: { port: { type: 'number', description: 'The port, e.g. 8080.' } }, required: ['port'] },
});

export const SERVICE_TOOL_NAMES: readonly string[] = serviceToolDefinitions.map((t) => t.name);

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const fail = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }], isError: true });
const json = (v: unknown): ToolResult => text(JSON.stringify(v, null, 2));

export interface Ctx {
  /** The folder the tool acts in (projectPath). */
  folder: string;
  /** The project root or worktree holding it: config and records live here. */
  root: string;
  rules: ServiceRules;
}

/**
 * The folder a service tool acts in and the root holding its configuration
 * and records (REQ-SVC-020): the project's repository or worktree holding the
 * folder, else the repository inside the project that holds it, else the
 * folder itself.
 */
export async function serviceScope(projectRoot: string, projectPath: unknown): Promise<{ ok: true; ctx: Ctx } | { ok: false; reason: string }> {
  const scope = await scopeBuildPath(projectRoot, projectPath);
  if (!scope.ok) return { ok: false, reason: scope.reason };
  const folder = scope.path;
  const repos = await projectRepos(projectRoot);
  const roots = [repos?.root, ...(repos?.worktrees ?? [])].filter((r): r is string => !!r).sort((a, b) => b.length - a.length);
  let root = roots.find((r) => isInside(folder, r));
  if (!root) {
    const own = await repoOf(folder);
    root = own && isInside(own.top, projectRoot) ? own.top : folder;
  }
  return { ok: true, ctx: { folder, root, rules: loadServiceRules(root) } };
}

/** Check every planned service and write the plan file (REQ-SVC-020). */
export async function checkCatalog(ctx: Ctx): Promise<{ services: CheckedService[]; startOrder: string[] | string; problems: string[]; file: string }> {
  const { plans, problems } = catalog(ctx);
  const services: CheckedService[] = [];
  for (const p of plans) services.push(await checkService(p, ctx.root));
  const order = startOrder(plans);
  const so = order.allow ? order.value : order.reason;
  return { services, startOrder: so, problems, file: writePlanFile(ctx.root, ctx.folder, services, so) };
}

/** Handle one service tool. `projectRoot` is the project the server serves. */
export async function handleServiceTool(toolName: string, args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const scoped = await serviceScope(projectRoot, args.projectPath);
  if (!scoped.ok) return fail(scoped.reason);
  const { ctx } = scoped;
  const { rules } = ctx;
  const result = await dispatch(toolName, args, ctx);
  if (rules.warnings.length) {
    const note = `Configuration warning: ${rules.warnings.join(' ')}`;
    if (result.isError) result.content[0]!.text += `\n${note}`;
    else result.content.push({ type: 'text', text: note });
  }
  return result;
}

// ---------------------------------------------------------------- the catalog

/** A path given to a tool, made absolute and checked to lie inside `folder` (symlinks followed). */
function insidePath(folder: string, p: unknown, what: string): { ok: true; path: string } | { ok: false; reason: string } {
  if (typeof p !== 'string' || p.trim() === '') return { ok: false, reason: `${what} must be a path.` };
  const abs = path.resolve(folder, p);
  let real = abs;
  try {
    real = fs.realpathSync.native(abs);
  } catch {
    try { real = path.join(fs.realpathSync.native(path.dirname(abs)), path.basename(abs)); } catch { /* parent missing */ }
  }
  if (!isInside(real, folder)) return { ok: false, reason: `Refused: ${real} is outside ${folder}; the service tools act only inside the project.` };
  return { ok: true, path: real };
}

/** Detected services merged with declared ones, with the implicit frontend-after-backend order. */
export function catalog(ctx: Ctx, portFor?: { id: string; port: number }): { plans: ServicePlan[]; problems: string[] } {
  const tree = fsTree(ctx.folder);
  const problems: string[] = [];
  const define = ctx.rules.define;
  const plans: ServicePlan[] = detectServices(tree).map((svc) => {
    const def = define[svc.id];
    const port = portFor?.id === svc.id ? portFor.port : def?.port;
    const plan = planService(tree, svc, ctx.folder, { root: ctx.root, port });
    if (!def) return plan;
    const merged: ServicePlan = { ...plan, source: 'detected+declared', env: { ...plan.env, ...(def.env ?? {}) } };
    if (def.command) {
      const [cmd, ...rest] = def.command as [string, ...string[]];
      Object.assign(merged, { command: /[\\/]/.test(cmd) ? path.resolve(plan.folder, cmd) : cmd, args: rest, problem: undefined });
    }
    if (def.health) merged.health = def.health;
    if (def.dependsOn) merged.dependsOn = def.dependsOn;
    if (def.startTimeoutSeconds) merged.startTimeoutMs = def.startTimeoutSeconds * 1000;
    return merged;
  });
  for (const [id, def] of Object.entries(define)) {
    if (plans.some((p) => p.id === id)) continue;
    if (!def.folder || !def.command || def.port === undefined) {
      problems.push(`specship.config.json: services.define.${id} matches no detected service, so it needs a folder, a command and a port.`);
      continue;
    }
    const folder = path.resolve(ctx.root, def.folder);
    const [cmd, ...rest] = def.command as [string, ...string[]];
    const port = portFor?.id === id ? portFor.port : def.port;
    plans.push({
      id, kind: 'custom', role: 'backend', folder, command: /[\\/]/.test(cmd) ? path.resolve(folder, cmd) : cmd, args: rest,
      port, health: def.health ?? '/', env: { PORT: String(port), ...(def.env ?? {}) }, dependsOn: def.dependsOn ?? [],
      ...(def.startTimeoutSeconds ? { startTimeoutMs: def.startTimeoutSeconds * 1000 } : {}), source: 'declared',
    });
  }
  if (!plans.some((p) => p.dependsOn.length)) {
    const backends = plans.filter((p) => p.role === 'backend').map((p) => p.id);
    for (const p of plans) if (p.role === 'frontend') p.dependsOn = backends;
  }
  return { plans, problems };
}

const describePlan = (p: ServicePlan) => ({
  id: p.id, kind: p.kind, role: p.role, folder: p.folder, command: [p.command, ...p.args], port: p.port, health: p.health,
  dependsOn: p.dependsOn, source: p.source, ...(Object.keys(p.env).length ? { env: p.env } : {}), ...(p.problem ? { problem: p.problem } : {}),
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const startResult = ({ ok, ...rest }: Extract<StartOutcome, { ok: true }>) => rest;

// ---------------------------------------------------------------- dispatch

async function dispatch(toolName: string, args: Record<string, unknown>, ctx: Ctx): Promise<ToolResult> {
  switch (toolName) {
    case 'specship_god_service_detect': {
      const { plans } = catalog(ctx);
      const checked = await checkCatalog(ctx);
      return json({
        folder: ctx.folder,
        services: plans.map((p) => {
          const c = checked.services.find((x) => x.id === p.id)!;
          return { ...describePlan(p), program: c.program, status: c.status, problems: c.problems };
        }),
        startOrder: checked.startOrder,
        ...(checked.problems.length ? { configProblems: checked.problems } : {}),
        planFile: checked.file,
        save: `To keep these plans in specship.config.json for the team, the developer runs \`specship services save ${ctx.folder}\` in their own terminal (the agent's tools never write that file).`,
      });
    }
    case 'specship_god_service_start':
      return start(args, ctx);
    case 'specship_god_service_stop':
      return stop(args.id, ctx);
    case 'specship_god_service_restart': {
      if (args.id !== undefined && typeof args.id !== 'string') return fail('Refused: id must be a string.');
      const stopped = await stop(args.id, ctx);
      if (stopped.isError && args.id !== undefined && !/not running/.test(stopped.content[0]!.text)) return stopped;
      const started = await start({ id: args.id, port: args.port }, ctx);
      started.content.unshift({ type: 'text', text: stopped.content[0]!.text });
      return started;
    }
    case 'specship_god_service_status': {
      const { plans } = catalog(ctx);
      return json({ services: await serviceStatus(ctx.root, plans) });
    }
    case 'specship_god_service_logs': {
      if (typeof args.id !== 'string' || !SERVICE_ID.test(args.id)) return fail('Refused: id must be a service id.');
      const file = logFile(ctx.root, args.id);
      if (!fs.existsSync(file)) return fail(`There is no log for ${args.id}: SpecShip has not started it in ${ctx.root}.`);
      return text(tailLines(file, clampLogLines(args.lines)) || '(the log is empty)');
    }
    case 'specship_god_http_request':
      return httpRequest(args, ctx);
    case 'specship_god_proxy_check':
      return proxyCheck(args, ctx);
    case 'specship_god_docker_status': {
      const r = await docker(['ps', ...(args.all === true ? ['-a'] : []), '--format', '{{json .}}'], ctx, 15_000);
      if ('error' in r) return fail(r.error);
      const containers = r.stdout.split('\n').filter((l) => l.trim()).map((l) => {
        try {
          const c = JSON.parse(l);
          return { name: c.Names, image: c.Image, state: c.State, status: c.Status, ports: c.Ports, id: c.ID };
        } catch {
          return { raw: l };
        }
      });
      return json({ containers });
    }
    case 'specship_god_docker_logs': {
      if (!isContainerName(args.container)) return fail('Refused: container must be a container name or id (letters, digits, _ . -, starting with a letter or digit).');
      const tail = clampDockerTail(args.tail);
      const r = await docker(['logs', '--tail', String(tail), ...(args.timestamps === true ? ['--timestamps'] : []), args.container as string], ctx, 30_000, true);
      if ('error' in r) return fail(r.error);
      return text(r.stdout.trimEnd() || '(no log lines)');
    }
    case 'specship_god_docker_compose': {
      let file: string | undefined;
      if (args.file !== undefined) {
        const p = insidePath(ctx.folder, args.file, 'file');
        if (!p.ok) return fail(p.reason);
        file = p.path;
        if (!fs.existsSync(file)) return fail(`${file} does not exist.`);
      } else {
        file = COMPOSE_FILES.map((f) => path.join(ctx.folder, f)).find((f) => fs.existsSync(f));
        if (!file) return fail(`There is no compose file in ${ctx.folder} (looked for ${COMPOSE_FILES.join(', ')}).`);
      }
      const d = decideComposeArgs(args.action, file, ctx.folder);
      if (!d.allow) return fail(d.reason);
      const r = await docker(d.value, ctx, 300_000, true);
      if ('error' in r) return fail(r.error);
      return text(r.stdout.trimEnd() || `docker compose ${args.action as string} finished.`);
    }
    case 'specship_god_port_info':
      return handlePortInfo(args, ctx);
    case 'specship_god_bundle_size':
      return bundleSize(args, ctx);
    case 'specship_god_visual_diff':
      return visualDiff(args, ctx);
    default:
      return fail(`Unknown service tool: ${toolName}`);
  }
}

// ---------------------------------------------------------------- start / stop

async function start(args: Record<string, unknown>, ctx: Ctx): Promise<ToolResult> {
  const { rules } = ctx;
  if (args.port !== undefined && !(Number.isInteger(args.port) && (args.port as number) >= 1 && (args.port as number) <= 65535)) {
    return fail('Refused: port must be a whole number from 1 to 65535.');
  }
  if (args.env !== undefined && !(args.env && typeof args.env === 'object' && !Array.isArray(args.env) && Object.values(args.env).every((v) => typeof v === 'string'))) {
    return fail('Refused: env must map names to strings.');
  }
  if (args.timeoutSeconds !== undefined && !(Number.isInteger(args.timeoutSeconds) && (args.timeoutSeconds as number) >= 5 && (args.timeoutSeconds as number) <= 1800)) {
    return fail('Refused: timeoutSeconds must be a whole number from 5 to 1800.');
  }
  const env = args.env as Record<string, string> | undefined;
  const timeoutFor = (p: ServicePlan): number => (args.timeoutSeconds as number | undefined) !== undefined ? (args.timeoutSeconds as number) * 1000 : p.startTimeoutMs ?? rules.startTimeoutMs;
  const opts = (p: ServicePlan) => ({ root: ctx.root, memoryMb: rules.memoryMb, timeoutMs: timeoutFor(p), env });

  if (args.command !== undefined) {
    if (typeof args.id !== 'string' || !SERVICE_ID.test(args.id)) return fail('Refused: a command needs an id of lowercase letters, digits and -, at most 40 characters.');
    if (args.port === undefined) return fail('Refused: a command needs a port to check and wait on.');
    if (args.health !== undefined && (typeof args.health !== 'string' || !args.health.startsWith('/'))) return fail('Refused: health must be a path starting with /.');
    const { plans } = catalog(ctx);
    if (plans.some((p) => p.id === args.id)) return fail(`Refused: the id "${args.id}" is already used by a detected or declared service; start that one by id or pick another id.`);
    const d = decideServiceCommand(args.command, ctx.folder);
    if (!d.allow) return fail(d.reason);
    const [command, ...rest] = d.value as [string, ...string[]];
    const port = args.port as number;
    const plan: ServicePlan = {
      id: args.id, kind: 'custom', role: 'backend', folder: ctx.folder, command, args: rest, port,
      health: (args.health as string | undefined) ?? '/', env: { PORT: String(port) }, dependsOn: [], source: 'agent',
    };
    const o = await startService(plan, opts(plan));
    return o.ok ? json(startResult(o)) : fail(o.message);
  }

  if (args.id !== undefined && typeof args.id !== 'string') return fail('Refused: id must be a string.');
  const id = args.id as string | undefined;
  const { plans, problems } = catalog(ctx, id && args.port !== undefined ? { id, port: args.port as number } : undefined);
  if (id !== undefined) {
    const plan = plans.find((p) => p.id === id);
    if (!plan) return fail(`There is no service "${id}". Known services: ${plans.map((p) => p.id).join(', ') || 'none'}.${problems.length ? ` ${problems.join(' ')}` : ''}`);
    const o = await startService(plan, opts(plan));
    return o.ok ? json(startResult(o)) : fail(o.message + (await preflightNote(plan, ctx)));
  }
  if (args.port !== undefined) return fail('Refused: port needs an id; the stack starts each service on its own port.');
  if (plans.length === 0) return fail(`No services were found in ${ctx.folder}. Declare one under services.define in specship.config.json, or start a command with an id and a port.`);
  const order = startOrder(plans);
  if (!order.allow) return fail(order.reason);
  const started: unknown[] = [];
  for (const sid of order.value) {
    const plan = plans.find((p) => p.id === sid)!;
    const o = await startService(plan, opts(plan));
    if (!o.ok) {
      return fail(`${sid} failed to start, so the stack stopped there.${started.length ? ` Already running: ${started.map((s) => (s as { id: string }).id).join(', ')}.` : ''}\n${o.message}${await preflightNote(plan, ctx)}`);
    }
    started.push(o);
  }
  return json({ started });
}

/** The checks' problems for a service that failed to start (REQ-SVC-020.A6), or ''. */
async function preflightNote(plan: ServicePlan, ctx: Ctx): Promise<string> {
  try {
    const c = await checkService(plan, ctx.root);
    // The port is free again once the failed process is gone; only the other problems explain the failure.
    const problems = c.problems.filter((p) => !p.startsWith(`port ${plan.port} `));
    return problems.length ? `\nChecks before start found:\n${problems.map((p) => `- ${p}`).join('\n')}` : '';
  } catch {
    return '';
  }
}

async function stop(id: unknown, ctx: Ctx): Promise<ToolResult> {
  if (id !== undefined) {
    if (typeof id !== 'string' || !SERVICE_ID.test(id)) return fail('Refused: id must be a service id.');
    const o = await stopService(ctx.root, id);
    return o.stopped ? text(o.message) : fail(o.message);
  }
  const records = readRecords(ctx.root);
  if (records.length === 0) return text('No services started by SpecShip are running.');
  const { plans } = catalog(ctx);
  const order = startOrder(plans);
  const ranked = order.allow ? [...order.value].reverse() : [];
  const ids = [...new Set(records.map((r) => r.id))].sort((a, b) => {
    const ia = ranked.indexOf(a), ib = ranked.indexOf(b);
    return (ia === -1 ? Infinity : ia) - (ib === -1 ? Infinity : ib);
  });
  const results = [];
  for (const sid of ids) results.push(await stopService(ctx.root, sid));
  return text(results.map((r) => r.message).join('\n'));
}

// ---------------------------------------------------------------- http

async function httpRequest(args: Record<string, unknown>, ctx: Ctx): Promise<ToolResult> {
  const d = decideHttpTarget(args.url, ctx.rules.http);
  if (!d.allow) return fail(d.reason);
  const graphql = args.graphql as { query?: unknown; variables?: unknown } | undefined;
  if (graphql !== undefined && (!graphql || typeof graphql.query !== 'string')) return fail('Refused: graphql needs a query string.');
  const method = typeof args.method === 'string' ? args.method.toUpperCase() : graphql ? 'POST' : 'GET';
  if (!HTTP_METHODS.includes(method)) return fail(`Refused: method must be one of ${HTTP_METHODS.join(', ')}.`);
  if (args.headers !== undefined && !(args.headers && typeof args.headers === 'object' && !Array.isArray(args.headers) && Object.values(args.headers).every((v) => typeof v === 'string'))) {
    return fail('Refused: headers must map names to strings.');
  }
  const body = graphql ? { query: graphql.query, variables: graphql.variables ?? {} } : args.body;
  try {
    const answer = await sendRequest({
      url: d.value, method, headers: args.headers as Record<string, string> | undefined, body,
      insecure: args.insecure === true, timeoutMs: ctx.rules.http.timeoutMs, maxBytes: ctx.rules.http.maxResponseBytes,
    });
    return json(answer);
  } catch (e) {
    return fail(`${method} ${d.value.href} failed: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------- proxy

async function proxyCheck(args: Record<string, unknown>, ctx: Ctx): Promise<ToolResult> {
  const { plans } = catalog(ctx);
  const frontends = plans.filter((p) => p.role === 'frontend');
  let frontend: ServicePlan | undefined;
  if (args.id !== undefined) {
    frontend = plans.find((p) => p.id === args.id);
    if (!frontend) return fail(`There is no service "${String(args.id)}". Known services: ${plans.map((p) => p.id).join(', ') || 'none'}.`);
  } else if (frontends.length === 1) frontend = frontends[0];
  else if (frontends.length === 0) frontend = { folder: ctx.folder } as ServicePlan;
  else return fail(`There are several frontends (${frontends.map((p) => p.id).join(', ')}); pass id.`);
  const folder = frontend!.folder;
  const file = findProxyConfig(folder);
  if (!file) return fail(`There is no proxy configuration in ${folder}: looked for vite.config.* and proxy.conf.json.`);

  let backendPort: number | undefined;
  if (args.targetPort !== undefined) {
    if (!Number.isInteger(args.targetPort) || (args.targetPort as number) < 1 || (args.targetPort as number) > 65535) return fail('Refused: targetPort must be a whole number from 1 to 65535.');
    backendPort = args.targetPort as number;
  } else {
    const backends = plans.filter((p) => p.role === 'backend' && (frontend!.dependsOn?.length ? frontend!.dependsOn.includes(p.id) : true));
    if (backends.length !== 1) return fail(`Cannot tell which backend the proxy should target (${backends.length} candidates: ${backends.map((b) => b.id).join(', ') || 'none'}); pass targetPort.`);
    const running = await runningRecord(ctx.root, backends[0]!.id);
    backendPort = running?.port ?? backends[0]!.port;
  }

  const original = fs.readFileSync(file, 'utf-8');
  const targets = findProxyTargets(original);
  const routes = targets.map((t) => ({ route: t.route, target: t.target, port: t.port, local: t.local, matches: !t.local || t.port === null || t.port === backendPort }));
  const result: Record<string, unknown> = { file, backendPort, routes, mismatched: routes.filter((r) => !r.matches).length };
  if (args.align === true) {
    const aligned = alignProxyPorts(original, backendPort);
    if (aligned.changed.length) {
      fs.writeFileSync(file, aligned.text);
      const before = original.split('\n');
      result.changedLines = aligned.text.split('\n').flatMap((line, i) => (line !== before[i] ? [{ line: i + 1, before: before[i], after: line }] : []));
    }
    result.aligned = aligned.changed;
  }
  if (args.probe === true) {
    const fe = frontend!.id ? await runningRecord(ctx.root, frontend!.id) : null;
    if (!fe) result.probe = 'The frontend is not running under SpecShip; start it with specship_god_service_start to probe the routes.';
    else {
      const probes = [];
      for (const t of targets.filter((x) => x.local && !/[\^$*+?()[\]{}|\\]/.test(x.route))) {
        try {
          const a = await sendRequest({ url: new URL(`http://127.0.0.1:${fe.port}${t.route}`), method: 'GET', timeoutMs: 10_000, maxBytes: 4096 });
          probes.push({ route: t.route, status: a.status });
        } catch (e) {
          probes.push({ route: t.route, error: (e as Error).message });
        }
      }
      result.probe = probes;
    }
  }
  return json(result);
}

// ---------------------------------------------------------------- docker

async function docker(dockerArgs: string[], ctx: Ctx, timeoutMs: number, merge = false): Promise<RunResult | { error: string }> {
  const r = await runProgram('docker', dockerArgs, { cwd: ctx.folder, timeoutMs, keep: 'tail', mergeStderr: merge });
  if (r.code === 127) return { error: 'Docker is not installed: docker was not found on the PATH.' };
  const all = `${r.stdout}\n${r.stderr}`;
  if (r.code !== 0 && /Cannot connect to the Docker daemon|docker daemon is not running|error during connect/i.test(all)) {
    return { error: `Docker is not running: ${all.trim().split('\n').pop()}` };
  }
  if (r.timedOut) return { error: `docker ${dockerArgs[0]} was stopped after ${timeoutMs / 1000} s, its time limit.\n${r.stdout}`.trimEnd() };
  if (r.code !== 0) return { error: `docker ${dockerArgs.slice(0, 2).join(' ')} failed with exit code ${r.code}\n${[r.stdout.trim(), r.stderr].filter(Boolean).join('\n')}`.trimEnd() };
  return r;
}

// ---------------------------------------------------------------- bundle size

const MAX_BUNDLE_FILES = 20_000;

async function bundleSize(args: Record<string, unknown>, ctx: Ctx): Promise<ToolResult> {
  let folder = ctx.folder;
  if (args.id !== undefined) {
    const plan = catalog(ctx).plans.find((p) => p.id === args.id);
    if (!plan) return fail(`There is no service "${String(args.id)}".`);
    folder = plan.folder;
  }
  let out: string | undefined;
  if (args.outDir !== undefined) {
    const p = insidePath(ctx.folder, path.resolve(folder, String(args.outDir)), 'outDir');
    if (!p.ok) return fail(p.reason);
    out = p.path;
    if (!fs.existsSync(out)) return fail(`${out} does not exist; build the frontend first.`);
  } else {
    out = ['dist', 'build'].map((d) => path.join(folder, d)).find((d) => fs.existsSync(d));
    if (!out) return fail(`There is no dist or build folder in ${folder}; build the frontend first.`);
  }
  const files: BundleFile[] = [];
  let truncated = false;
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= MAX_BUNDLE_FILES) { truncated = true; return; }
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && /\.(m?js|cjs|css)$/i.test(e.name)) {
        const buf = fs.readFileSync(p);
        files.push({ path: path.relative(out!, p).split(path.sep).join('/'), size: buf.length, gzip: zlib.gzipSync(buf).length });
      }
    }
  };
  walk(out);
  const budgetKb = args.budgetKb !== undefined ? clampInt(args.budgetKb, 1, 100000, ctx.rules.bundleBudgetKb) : ctx.rules.bundleBudgetKb;
  const ranked = rankBundleFiles(files, budgetKb);
  return json({ folder: out, budgetKb, ...ranked, ...(truncated ? { note: `Only the first ${MAX_BUNDLE_FILES} files were read.` } : {}) });
}

// ---------------------------------------------------------------- visual diff

function readPng(file: string): Image | string {
  let buf: Buffer;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return `${file} cannot be read.`;
  }
  try {
    return decodePng(buf);
  } catch (e) {
    if (e instanceof PngError) return `${file}: ${e.message}`;
    throw e;
  }
}

async function visualDiff(args: Record<string, unknown>, ctx: Ctx): Promise<ToolResult> {
  const before = insidePath(ctx.folder, args.before, 'before');
  if (!before.ok) return fail(before.reason);
  const after = insidePath(ctx.folder, args.after, 'after');
  if (!after.ok) return fail(after.reason);
  const diff = insidePath(ctx.folder, args.diffPath ?? after.path.replace(/(\.png)?$/i, '.diff.png'), 'diffPath');
  if (!diff.ok) return fail(diff.reason);
  if (diff.path === before.path || diff.path === after.path) return fail('Refused: diffPath must not be one of the images being compared.');
  const threshold = args.threshold === undefined ? 0.1 : args.threshold;
  if (typeof threshold !== 'number' || !(threshold >= 0 && threshold <= 100)) return fail('Refused: threshold must be a percentage from 0 to 100.');
  const tolerance = args.tolerance === undefined ? 0 : args.tolerance;
  if (!Number.isInteger(tolerance) || (tolerance as number) < 0 || (tolerance as number) > 255) return fail('Refused: tolerance must be a whole number from 0 to 255.');

  const a = readPng(before.path);
  if (typeof a === 'string') return fail(`Refused: ${a}`);
  const b = readPng(after.path);
  if (typeof b === 'string') return fail(`Refused: ${b}`);
  if (a.width !== b.width || a.height !== b.height) {
    return json({ passed: false, sameSize: false, before: { width: a.width, height: a.height }, after: { width: b.width, height: b.height } });
  }
  const differing = comparePixels(a, b, tolerance as number);
  const percent = (differing / (a.width * a.height)) * 100;
  const passed = percent <= threshold;
  const result: Record<string, unknown> = { passed, sameSize: true, width: a.width, height: a.height, differingPixels: differing, percent: Number(percent.toFixed(4)), threshold, tolerance };
  if (!passed) {
    fs.mkdirSync(path.dirname(diff.path), { recursive: true });
    fs.writeFileSync(diff.path, encodePng(differenceImage(a, b, tolerance as number)));
    result.diffPath = diff.path;
  }
  return json(result);
}

// ---------------------------------------------------------------- REQ-SHELL-011

/** Whether a port is in use, and by which process (REQ-SHELL-011). */
export async function handlePortInfo(args: Record<string, unknown>, ctx: Ctx): Promise<ToolResult> {
  const port = args.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return fail('Refused: port must be a whole number from 1 to 65535.');
  if (!(await portAccepts(port))) return text(JSON.stringify({ port, inUse: false }, null, 2));
  const pid = await findPortOwner(port);
  const commandLine = pid ? await processCommandLine(pid) : null;
  const rec = readRecords(ctx.root).find((r) => r.port === port && (pid === null || r.pid === pid));
  return text(JSON.stringify({
    port, inUse: true, pid, commandLine,
    startedBySpecShip: rec ? { id: rec.id, startedAt: rec.startedAt, logFile: rec.logFile } : null,
    ...(rec ? {} : { note: 'SpecShip did not start this program, so it will not stop it; ask the developer, or use another port.' }),
  }, null, 2));
}
