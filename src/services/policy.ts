/**
 * What the god service tools may do (SVC-DOC). Every decision here is pure,
 * or reads only `specship.config.json`, so each rule is tested on its own.
 *
 * - Declared services and limits (REQ-SVC-004, REQ-SVC-018) from the
 *   `services` section of `specship.config.json`, a guard file the agent
 *   cannot edit.
 * - Start order (REQ-SVC-004.P1), an agent's own start command
 *   (REQ-SVC-005.P1), which recorded processes may be stopped
 *   (REQ-SVC-006.P1), log length (REQ-SVC-008.P1), container names
 *   (REQ-SVC-014.P1), compose arguments (REQ-SVC-015.P1) and the bundle
 *   ranking (REQ-SVC-016.P1).
 */

import * as fs from 'fs';
import * as path from 'path';
import { isInside, type Decision } from '../buildtools/policy';

const allow = <T>(value: T): Decision<T> => ({ allow: true, value });
const refuse = <T>(reason: string): Decision<T> => ({ allow: false, reason: `Refused: ${reason}` });

export const SERVICE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A whole number within bounds, else the default. */
export function clampInt(v: unknown, min: number, max: number, dflt: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) return dflt;
  return Math.min(max, Math.floor(v));
}

// ---------------------------------------------------------------- REQ-SVC-004, REQ-SVC-018

export interface ServiceDefinition {
  folder?: string;
  command?: string[];
  port?: number;
  health?: string;
  env?: Record<string, string>;
  dependsOn?: string[];
  startTimeoutSeconds?: number;
}

export interface ServiceRules {
  startTimeoutMs: number;
  memoryMb: number;
  bundleBudgetKb: number;
  http: { allowedHosts: string[]; blockedHosts: string[]; timeoutMs: number; maxResponseBytes: number };
  define: Record<string, ServiceDefinition>;
  warnings: string[];
}

export const defaultServiceRules = (): ServiceRules => ({
  startTimeoutMs: 120_000,
  memoryMb: 512,
  bundleBudgetKb: 500,
  http: { allowedHosts: [], blockedHosts: [], timeoutMs: 30_000, maxResponseBytes: 24 * 1024 },
  define: {},
  warnings: [],
});

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
export const HOST_PATTERN = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$|^\[?[0-9a-f:.]+\]?$/i;

/** Why one `define` entry is invalid, or null when it is valid. */
function definitionProblem(def: unknown, root: string): string | null {
  if (!isObj(def)) return 'must be an object';
  if (def.folder !== undefined && (typeof def.folder !== 'string' || !isInside(path.resolve(root, def.folder), root))) return 'folder must be a folder inside the project';
  if (def.command !== undefined && (!isStrings(def.command) || def.command.length === 0)) return 'command must be a non-empty list of strings';
  if (def.port !== undefined && !isInt(def.port, 1, 65535)) return 'port must be a whole number from 1 to 65535';
  if (def.health !== undefined && (typeof def.health !== 'string' || !def.health.startsWith('/'))) return 'health must be a path starting with /';
  if (def.env !== undefined && (!isObj(def.env) || !Object.values(def.env).every((v) => typeof v === 'string'))) return 'env must map names to strings';
  if (def.dependsOn !== undefined && !isStrings(def.dependsOn)) return 'dependsOn must be a list of ids';
  if (def.startTimeoutSeconds !== undefined && !isInt(def.startTimeoutSeconds, 5, 1800)) return 'startTimeoutSeconds must be a whole number from 5 to 1800';
  return null;
}

/** The `services` section of `specship.config.json` under `root`, with defaults. */
export function loadServiceRules(root: string): ServiceRules {
  const rules = defaultServiceRules();
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(root, 'specship.config.json'), 'utf-8');
  } catch {
    return rules;
  }
  let cfg: unknown;
  try {
    cfg = JSON.parse(raw);
  } catch {
    rules.warnings.push('specship.config.json is not valid JSON; using the default service settings.');
    return rules;
  }
  const section = isObj(cfg) ? cfg.services : undefined;
  if (section === undefined) return rules;
  if (!isObj(section)) {
    rules.warnings.push('specship.config.json: "services" must be an object; using the default service settings.');
    return rules;
  }
  const bad: string[] = [];
  const num = (key: string, min: number, max: number, set: (n: number) => void): void => {
    const v = section[key];
    if (v === undefined) return;
    if (isInt(v, min, max)) set(v);
    else bad.push(`services.${key} must be a whole number from ${min} to ${max}`);
  };
  num('startTimeoutSeconds', 5, 1800, (n) => { rules.startTimeoutMs = n * 1000; });
  num('memoryMb', 128, 16384, (n) => { rules.memoryMb = n; });
  num('bundleBudgetKb', 1, 100000, (n) => { rules.bundleBudgetKb = n; });
  const http = section.http;
  if (http !== undefined) {
    if (!isObj(http)) bad.push('services.http must be an object');
    else {
      for (const key of ['allowedHosts', 'blockedHosts'] as const) {
        const v = http[key];
        if (v === undefined) continue;
        if (isStrings(v) && v.every((h) => HOST_PATTERN.test(h))) rules.http[key] = v.map((h) => h.toLowerCase().replace(/^\[|\]$/g, ''));
        else bad.push(`services.http.${key} must be a list of host names or *.suffix patterns`);
      }
      if (http.timeoutSeconds !== undefined) {
        if (isInt(http.timeoutSeconds, 1, 300)) rules.http.timeoutMs = http.timeoutSeconds * 1000;
        else bad.push('services.http.timeoutSeconds must be a whole number from 1 to 300');
      }
      if (http.maxResponseKb !== undefined) {
        if (isInt(http.maxResponseKb, 1, 10240)) rules.http.maxResponseBytes = http.maxResponseKb * 1024;
        else bad.push('services.http.maxResponseKb must be a whole number from 1 to 10240');
      }
    }
  }
  const define = section.define;
  if (define !== undefined) {
    if (!isObj(define)) bad.push('services.define must be an object of services by id');
    else {
      for (const [id, def] of Object.entries(define)) {
        const problem = SERVICE_ID.test(id) ? definitionProblem(def, root) : 'the id must be lowercase letters, digits and -, at most 40 characters';
        if (problem) bad.push(`services.define.${id}: ${problem}; it is left out`);
        else rules.define[id] = def as ServiceDefinition;
      }
    }
  }
  if (bad.length) rules.warnings.push(`specship.config.json: ${bad.join('; ')}. Defaults are used for invalid values.`);
  return rules;
}

/**
 * The order to start services so each comes after those it depends on
 * (REQ-SVC-004.P1). Refused, naming the ids, for an unknown dependency or a
 * loop. Ties keep the input order.
 */
export function startOrder(services: readonly { id: string; dependsOn: readonly string[] }[]): Decision<string[]> {
  const ids = new Set(services.map((s) => s.id));
  const unknown = services.flatMap((s) => s.dependsOn.filter((d) => !ids.has(d)).map((d) => `${s.id} → ${d}`));
  if (unknown.length) return refuse(`unknown service in dependsOn: ${unknown.join(', ')}.`);
  const done = new Set<string>();
  const order: string[] = [];
  let progress = true;
  while (progress && order.length < services.length) {
    progress = false;
    for (const s of services) {
      if (done.has(s.id) || !s.dependsOn.every((d) => done.has(d))) continue;
      done.add(s.id);
      order.push(s.id);
      progress = true;
    }
  }
  if (order.length < services.length) {
    const stuck = services.filter((s) => !done.has(s.id)).map((s) => s.id);
    return refuse(`the dependsOn of ${stuck.join(', ')} form a loop.`);
  }
  return allow(order);
}

// ---------------------------------------------------------------- REQ-SVC-005

export const SERVICE_RUNTIMES: readonly string[] = Object.freeze([
  'node', 'npm', 'npx', 'yarn', 'pnpm', 'bun', 'deno', 'python', 'python3', 'py', 'uvicorn', 'gunicorn', 'flask',
  'java', 'mvn', 'gradle', 'go', 'cargo', 'dotnet', 'ruby', 'bundle', 'rails', 'php',
]);

const INLINE_CODE: Record<string, readonly string[]> = {
  node: ['-e', '-p', '--eval', '--print'], bun: ['-e', '-p', '--eval', '--print'], deno: ['eval'],
  python: ['-c'], python3: ['-c'], py: ['-c'], ruby: ['-e'], php: ['-r'],
};

/** The runtime a command's first argument names, by its file name without a Windows extension. */
const runtimeOf = (first: string): string => path.basename(first).replace(/\.(cmd|bat|exe)$/i, '').toLowerCase();

/** The argument that makes `args` publish or deploy for `runtime`, or null. */
function publishingArg(runtime: string, args: readonly string[]): string | null {
  if (['npm', 'yarn', 'pnpm', 'bun', 'cargo'].includes(runtime)) return args.find((a) => a === 'publish') ?? null;
  if (runtime === 'mvn' || runtime === 'mvnw') return args.find((a) => a === 'deploy' || a.startsWith('release:')) ?? null;
  if (runtime === 'gradle' || runtime === 'gradlew') return args.find((a) => /^:?([\w-]+:)*publish/i.test(a)) ?? null;
  if (runtime === 'dotnet') {
    const i = args.indexOf('nuget');
    return i !== -1 && args[i + 1] === 'push' ? 'nuget push' : null;
  }
  return null;
}

const isFileOnDisk = (p: string): boolean => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/**
 * An agent's own start command (REQ-SVC-005.P1): a listed runtime or a file
 * inside `folder` first, no code on the command line, no publishing. The
 * value is the command with a file path made absolute.
 */
export function decideServiceCommand(command: unknown, folder: string, isFile: (p: string) => boolean = isFileOnDisk): Decision<string[]> {
  if (!isStrings(command) || command.length === 0) return refuse('command must be a non-empty list of strings.');
  const [first, ...rest] = command as [string, ...string[]];
  let program = first;
  if (!SERVICE_RUNTIMES.includes(first)) {
    const file = path.resolve(folder, first);
    if (!/[\\/]/.test(first) && !first.startsWith('.')) {
      return refuse(`"${first}" is not a runtime the service tools start (${SERVICE_RUNTIMES.join(', ')}) or a path to a file in the project.`);
    }
    if (!isInside(file, folder) || !isFile(file)) return refuse(`"${first}" is not a file inside ${folder}.`);
    program = file;
  }
  const runtime = runtimeOf(first);
  const inline = (INLINE_CODE[runtime] ?? []).find((flag) => rest.some((a) => a === flag || a.startsWith(`${flag}=`)));
  if (inline) return refuse(`"${inline}" runs code given on the command line; put the code in a file in the project.`);
  const pub = publishingArg(runtime, rest);
  if (pub) return refuse(`"${pub}" publishes or deploys; the service tools only run services locally.`);
  return allow([program, ...rest]);
}

// ---------------------------------------------------------------- REQ-SVC-006

export interface ServiceRecord {
  id: string;
  pid: number;
  port: number;
  /** The process's command line when it became ready ('' when the system could not report it). */
  commandLine: string;
  command: string[];
  folder: string;
  logFile: string;
  startedAt: string;
  health: string;
  kind: string;
}

/**
 * The process ids to stop (REQ-SVC-006.P1): recorded services (for `id`, or
 * all) whose process is alive and still runs the recorded command line.
 */
export function decideStop(records: readonly Pick<ServiceRecord, 'id' | 'pid' | 'commandLine'>[], live: ReadonlyMap<number, string>, id?: string): number[] {
  return records
    .filter((r) => id === undefined || r.id === id)
    .filter((r) => live.has(r.pid) && live.get(r.pid) === r.commandLine)
    .map((r) => r.pid);
}

// ---------------------------------------------------------------- REQ-SVC-008, REQ-SVC-014

/** Log lines to return: 1..2000, default 100 (REQ-SVC-008.P1). */
export const clampLogLines = (n: unknown): number => clampInt(n, 1, 2000, 100);

/** Container log lines: 1..1000, default 100. */
export const clampDockerTail = (n: unknown): number => clampInt(n, 1, 1000, 100);

/** A Docker container name or id (REQ-SVC-014.P1). */
export const isContainerName = (name: unknown): boolean => typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name);

// ---------------------------------------------------------------- REQ-SVC-015

export const COMPOSE_ACTIONS: readonly string[] = Object.freeze(['up', 'down', 'restart', 'status']);
export const COMPOSE_FILES: readonly string[] = Object.freeze(['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml']);

/** `docker` arguments for a compose action on a file inside `folder` (REQ-SVC-015.P1). */
export function decideComposeArgs(action: unknown, file: string, folder: string): Decision<string[]> {
  if (typeof action !== 'string' || !COMPOSE_ACTIONS.includes(action)) {
    return refuse(`action must be one of ${COMPOSE_ACTIONS.join(', ')}.`);
  }
  const abs = path.resolve(folder, file);
  if (!isInside(abs, folder)) return refuse(`${abs} is outside ${folder}.`);
  const tail: Record<string, string[]> = { up: ['up', '-d'], down: ['down'], restart: ['restart'], status: ['ps', '--format', 'json'] };
  return allow(['compose', '-f', abs, ...tail[action]!]);
}

// ---------------------------------------------------------------- REQ-SVC-016

export interface BundleFile { path: string; size: number; gzip: number }
export const BUNDLE_EXTS: readonly string[] = Object.freeze(['.js', '.mjs', '.cjs', '.css']);

/** The ten largest scripts and styles by compressed size, with the totals (REQ-SVC-016.P1). */
export function rankBundleFiles(files: readonly BundleFile[], budgetKb: number): {
  largest: (BundleFile & { overBudget: boolean })[];
  totals: { files: number; size: number; gzip: number };
} {
  const kept = files.filter((f) => BUNDLE_EXTS.includes(path.extname(f.path).toLowerCase()));
  const sorted = [...kept].sort((a, b) => b.gzip - a.gzip || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    largest: sorted.slice(0, 10).map((f) => ({ ...f, overBudget: f.gzip > budgetKb * 1024 })),
    totals: { files: kept.length, size: kept.reduce((s, f) => s + f.size, 0), gzip: kept.reduce((s, f) => s + f.gzip, 0) },
  };
}
