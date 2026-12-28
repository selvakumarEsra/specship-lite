/**
 * Command tools the developer declares (CMD-DOC): the `commands` section of
 * `specship.config.json` (REQ-CMD-003), the `specship tools` edits
 * (REQ-CMD-004), the one MCP tool that runs them (REQ-CMD-005), and its
 * definition, which follows the config while the session runs (REQ-CMD-006).
 *
 * One tool, not a tool per command: Gemini CLI's policy wildcards match only a
 * whole server, so a per-command tool could not be allowed by the user-wide
 * policy file (checked against Gemini CLI 0.74.1).
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ToolDefinition, ToolResult } from './tools';
import { isInside } from '../build/policy';
import { programFailure } from './build-tools';
import { findProgram, launchCommand } from '../services/manager';
import { programEnv, runProgram } from '../exec/run';
import { redirectFor } from './shell-redirects';

export const COMMAND_TOOL_NAME = 'specship_yolo_cmd_run';
const CONFIG_FILE = 'specship.config.json';
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PLACEHOLDER_RE = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
/** A value with no declared pattern: one plain token, never an option. */
const DEFAULT_VALUE_RE = /^[A-Za-z0-9._:/@=+,-]{1,200}$/;
const DEFAULT_TIMEOUT_S = 120;

/** Programs that would turn a declared command into "run anything". */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'cmd', 'powershell', 'pwsh']);
const LAUNCHERS = new Set(['env', 'sudo', 'su', 'doas', 'xargs', 'nohup', 'eval', 'exec', 'start', 'runas', 'time', 'nice']);
const INTERPRETERS = new Set(['node', 'python', 'python3', 'py', 'ruby', 'perl', 'php', 'deno', 'bun', 'osascript']);
const INLINE_CODE_FLAGS = new Set(['-e', '-c', '-p', '-r', '--eval', '--print', '-command', '-Command', '-EncodedCommand', 'eval']);
/** Guard G8 commands (REQ-GUARD-015); `git push` (G9) is checked separately. */
const GUARD_PREFIXES = ['specship approve', 'specship reject', 'specship bypass', 'specship workflow approve'];

export interface CommandParam { description?: string; pattern?: string }
export interface CommandTool {
  name: string;
  run: string[];
  description?: string;
  params: Record<string, CommandParam>;
  /** Absolute folder it runs in. */
  folder: string;
  timeoutMs: number;
}
export interface CommandCatalog { commands: CommandTool[]; warnings: string[] }

const programBase = (p: string): string => path.basename(p.replace(/\\/g, '/')).toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '');
const placeholdersOf = (s: string): string[] => [...s.matchAll(PLACEHOLDER_RE)].map((m) => m[1]!);

/** The first non-option git argument, skipping `-C <dir>` and `-c <k=v>`. */
function gitSubcommand(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '-C' || a === '-c') { i++; continue; }
    if (!a.startsWith('-')) return a;
  }
  return undefined;
}

/** One `commands` entry, checked (REQ-CMD-003). A string is the refusal. */
export function decideCommandEntry(name: string, raw: unknown, root: string): CommandTool | string {
  const where = `commands.${name}`;
  if (!NAME_RE.test(name)) return `${where}: the name must be 1 to 40 lowercase letters, digits or "-".`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return `${where} must be an object with a "run" list.`;
  const e = raw as Record<string, unknown>;
  const run = e.run;
  if (!Array.isArray(run) || run.length === 0 || !run.every((a) => typeof a === 'string' && a.length > 0 && !/[\0\r\n]/.test(a))) {
    return `${where}.run must be a non-empty list of program and arguments.`;
  }
  const [program, ...args] = run as string[];
  if (placeholdersOf(program!).length) return `${where}.run: the program itself cannot be a placeholder.`;
  const base = programBase(program!);
  if (SHELLS.has(base)) return `${where}.run: "${program}" is a shell; a declared command must name the program it runs.`;
  if (LAUNCHERS.has(base)) return `${where}.run: "${program}" runs another program; name that program instead.`;
  if (INTERPRETERS.has(base) && args.some((a) => INLINE_CODE_FLAGS.has(a))) {
    return `${where}.run: inline code (${args.find((a) => INLINE_CODE_FLAGS.has(a))}) is not allowed; declare a script file instead.`;
  }
  if (base === 'git' && gitSubcommand(args) === 'push') return `${where}.run: pushing is done by the developer or the ship stage (SpecShip guard G9).`;
  const joined = [base, ...args].join(' ');
  if (GUARD_PREFIXES.some((p) => joined === p || joined.startsWith(`${p} `))) {
    return `${where}.run: approvals are recorded only by the developer (SpecShip guard G8).`;
  }
  if (e.description !== undefined && (typeof e.description !== 'string' || e.description.length > 300)) {
    return `${where}.description must be text of at most 300 characters.`;
  }
  const used = new Set(args.flatMap(placeholdersOf));
  const params: Record<string, CommandParam> = {};
  if (e.params !== undefined) {
    if (!e.params || typeof e.params !== 'object' || Array.isArray(e.params)) return `${where}.params must be an object.`;
    for (const [p, def] of Object.entries(e.params as Record<string, unknown>)) {
      if (!used.has(p)) return `${where}.params.${p} matches no {${p}} in run.`;
      if (!def || typeof def !== 'object' || Array.isArray(def)) return `${where}.params.${p} must be an object.`;
      const d = def as Record<string, unknown>;
      const out: CommandParam = {};
      if (d.description !== undefined) {
        if (typeof d.description !== 'string') return `${where}.params.${p}.description must be text.`;
        out.description = d.description;
      }
      if (d.pattern !== undefined) {
        if (typeof d.pattern !== 'string' || d.pattern.length === 0 || d.pattern.length > 200) return `${where}.params.${p}.pattern must be a regular expression of at most 200 characters.`;
        try { new RegExp(`^(?:${d.pattern})$`); } catch { return `${where}.params.${p}.pattern is not a valid regular expression.`; }
        out.pattern = d.pattern;
      }
      params[p] = out;
    }
  }
  for (const p of used) params[p] ??= {};
  let folder = root;
  if (e.folder !== undefined) {
    if (typeof e.folder !== 'string' || e.folder.trim() === '') return `${where}.folder must be a path inside the project.`;
    folder = path.resolve(root, e.folder);
    if (!isInside(folder, root)) return `${where}.folder: ${e.folder} is outside the project.`;
  }
  let timeoutMs = DEFAULT_TIMEOUT_S * 1000;
  if (e.timeoutSeconds !== undefined) {
    const t = e.timeoutSeconds;
    if (typeof t !== 'number' || !Number.isInteger(t) || t < 5 || t > 3600) return `${where}.timeoutSeconds must be a whole number from 5 to 3600.`;
    timeoutMs = t * 1000;
  }
  return {
    name, run: run as string[], params, folder, timeoutMs,
    ...(typeof e.description === 'string' && e.description ? { description: e.description } : {}),
  };
}

/** Read the raw config object; a string is why it could not be read. */
function readConfig(root: string): Record<string, unknown> | null | string {
  let raw: string;
  try { raw = fs.readFileSync(path.join(root, CONFIG_FILE), 'utf-8'); } catch { return null; }
  try {
    const cfg = JSON.parse(raw) as unknown;
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return `${CONFIG_FILE} is not a JSON object.`;
    return cfg as Record<string, unknown>;
  } catch {
    return `${CONFIG_FILE} is not valid JSON.`;
  }
}

/** The declared commands of a project (REQ-CMD-003). */
export function loadCommandTools(root: string): CommandCatalog {
  const cfg = readConfig(root);
  if (cfg === null) return { commands: [], warnings: [] };
  if (typeof cfg === 'string') return { commands: [], warnings: [`${cfg} No commands are declared.`] };
  const section = cfg.commands;
  if (section === undefined) return { commands: [], warnings: [] };
  if (!section || typeof section !== 'object' || Array.isArray(section)) return { commands: [], warnings: [`${CONFIG_FILE}: "commands" must be an object.`] };
  const commands: CommandTool[] = [];
  const warnings: string[] = [];
  for (const [name, raw] of Object.entries(section as Record<string, unknown>)) {
    const d = decideCommandEntry(name, raw, root);
    if (typeof d === 'string') warnings.push(`${CONFIG_FILE}: ${d} It is not loaded.`);
    else commands.push(d);
  }
  commands.sort((a, b) => a.name.localeCompare(b.name));
  return { commands, warnings };
}

/** A stable fingerprint of what the tool's definition shows. */
export function commandSignature(root: string): string {
  const { commands } = loadCommandTools(root);
  return JSON.stringify(commands.map((c) => [c.name, c.run, c.description ?? '', c.params, c.folder, c.timeoutMs]));
}

// ---------------------------------------------------------------- REQ-CMD-005

/** The command line with its placeholders filled; a string is the refusal. */
export function fillCommand(cmd: CommandTool, params: unknown): string[] | string {
  const given = params === undefined ? {} : params;
  if (!given || typeof given !== 'object' || Array.isArray(given)) return 'Refused: params must be an object of parameter values.';
  const values = given as Record<string, unknown>;
  const names = Object.keys(cmd.params);
  const extra = Object.keys(values).filter((k) => !names.includes(k));
  if (extra.length) return `Refused: ${cmd.name} takes no parameter ${extra.join(', ')}${names.length ? ` (it takes ${names.join(', ')})` : ''}.`;
  for (const p of names) {
    const v = values[p];
    if (v === undefined) return `Refused: ${cmd.name} needs params.${p}${cmd.params[p]!.description ? ` (${cmd.params[p]!.description})` : ''}.`;
    if (typeof v !== 'string' && typeof v !== 'number') return `Refused: params.${p} must be text.`;
    const s = String(v);
    const pattern = cmd.params[p]!.pattern;
    const ok = !/[\0\r\n]/.test(s) && (pattern ? new RegExp(`^(?:${pattern})$`).test(s) : DEFAULT_VALUE_RE.test(s) && !s.startsWith('-'));
    if (!ok) {
      return `Refused: "${s}" is not allowed for params.${p}; ${pattern ? `it must match ${pattern}` : 'use one plain value (letters, digits and . _ : / @ = + , -, not starting with -)'}.`;
    }
  }
  return cmd.run.map((a, i) => (i === 0 ? a : a.replace(PLACEHOLDER_RE, (_, p: string) => String(values[p]))));
}

/** Run one declared command (REQ-CMD-005). */
export async function handleCommandRun(args: Record<string, unknown>, projectRoot: string): Promise<ToolResult> {
  const fail = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }], isError: true });
  const { commands, warnings } = loadCommandTools(projectRoot);
  const note = warnings.length ? `\nConfiguration warning: ${warnings.join(' ')}` : '';
  const names = commands.map((c) => c.name);
  const cmd = commands.find((c) => c.name === args.name);
  if (!cmd) {
    return fail(names.length
      ? `Refused: no declared command "${String(args.name)}". Declared: ${names.join(', ')}.${note}`
      : `Refused: this project declares no commands. The developer adds one with \`specship tools add <name> -- <program> <args…>\` in their own terminal.${note}`);
  }
  const line = fillCommand(cmd, args.params);
  if (typeof line === 'string') return fail(line + note);
  const [program, ...rest] = line as [string, ...string[]];
  if (!fs.existsSync(cmd.folder)) return fail(`${cmd.name} cannot run: its folder ${cmd.folder} does not exist.${note}`);
  const found = findProgram(program, cmd.folder, programEnv(process.env));
  if (!found) return fail(`${cmd.name} cannot run: the program "${program}" was not found on PATH or in ${cmd.folder}.${note}`);
  const launch = launchCommand(found, rest);
  if (typeof launch === 'string') return fail(launch + note);
  const r = await runProgram(launch.command, launch.args, {
    cwd: cmd.folder, timeoutMs: cmd.timeoutMs, keep: 'tail', mergeStderr: true, windowsVerbatimArguments: launch.windowsVerbatimArguments,
  });
  const label = line.join(' ');
  if (r.timedOut || r.code !== 0) {
    const res = programFailure(label, r);
    if (note) res.content[0]!.text += note;
    return res;
  }
  const out = (r.truncated ? `[output cut: showing the last 1 MB]\n${r.stdout}` : r.stdout).trimEnd();
  return { content: [{ type: 'text', text: (out || `${label} finished with no output.`) + note }] };
}

// ---------------------------------------------------------------- REQ-CMD-006

export const commandToolDefinition: ToolDefinition = {
  name: COMMAND_TOOL_NAME,
  description: 'Run a command the developer declared for this project in specship.config.json. Listed only when the project declares commands.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The declared command to run.' },
      params: { type: 'object', description: 'A value for each of the command\'s parameters, e.g. {"namespace": "dev"}.' },
    },
    required: ['name'],
  },
};

/** The definition for a project's declared commands. */
export function renderCommandTool(commands: readonly CommandTool[]): ToolDefinition {
  const lines = commands.map((c) => {
    const ps = Object.entries(c.params).map(([p, d]) => `${p}${d.description ? ` (${d.description})` : ''}`);
    return `- ${c.name}: ${c.description ? `${c.description} — ` : ''}\`${c.run.join(' ')}\`${ps.length ? `; params: ${ps.join(', ')}` : ''}`;
  });
  return {
    name: COMMAND_TOOL_NAME,
    description: [
      'Run a command the developer declared for this project (specship.config.json). Use this instead of running these commands in the shell — it needs no confirmation once SpecShip is trusted.',
      'Declared commands:',
      ...lines,
    ].join('\n'),
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The declared command to run.', enum: commands.map((c) => c.name) },
        params: { type: 'object', description: 'A value for each placeholder of the command, e.g. {"namespace": "dev"}; plain values only.' },
      },
      required: ['name'],
    },
  };
}

/** Replace the static command tool with the project's, or drop it when none are declared. */
export function withCommandTools(list: ToolDefinition[], root: string | null): ToolDefinition[] {
  const i = list.findIndex((t) => t.name === COMMAND_TOOL_NAME);
  if (i < 0) return list;
  const commands = root ? loadCommandTools(root).commands : [];
  if (commands.length === 0) return list.filter((t) => t.name !== COMMAND_TOOL_NAME);
  const out = [...list];
  out[i] = renderCommandTool(commands);
  return out;
}

/**
 * Call `onChange` when the project's declared commands change (REQ-CMD-006).
 * Polls the config file's stat once a second without keeping the process
 * alive; a rewrite with the same commands does not call back.
 */
export function watchCommandTools(root: string, onChange: () => void, intervalMs = 1000): () => void {
  const file = path.join(root, CONFIG_FILE);
  let sig = commandSignature(root);
  const listener = (cur: fs.Stats, prev: fs.Stats): void => {
    if (cur.mtimeMs === prev.mtimeMs && cur.size === prev.size) return;
    const next = commandSignature(root);
    if (next === sig) return;
    sig = next;
    try { onChange(); } catch { /* a listener never breaks the server */ }
  };
  fs.watchFile(file, { interval: intervalMs, persistent: false }, listener);
  return () => fs.unwatchFile(file, listener);
}

// ---------------------------------------------------------------- REQ-CMD-004

export interface AddOptions { description?: string; folder?: string; timeoutSeconds?: number; force?: boolean }

function writeConfig(root: string, cfg: Record<string, unknown>): void {
  fs.writeFileSync(path.join(root, CONFIG_FILE), JSON.stringify(cfg, null, 2) + '\n');
}

/** Add a declared command; a string is the refusal, nothing written. */
export function addCommandTool(root: string, name: string, run: string[], opts: AddOptions = {}): CommandTool | string {
  const cfg = readConfig(root);
  if (typeof cfg === 'string') return `${cfg} Fix it first; nothing was changed.`;
  const config = cfg ?? {};
  const section = config.commands ?? {};
  if (!section || typeof section !== 'object' || Array.isArray(section)) return `${CONFIG_FILE}: "commands" must be an object; nothing was changed.`;
  const existing = section as Record<string, unknown>;
  if (existing[name] !== undefined && !opts.force) return `A command named ${name} is already declared; pass --force to replace it.`;
  const entry: Record<string, unknown> = { run };
  if (opts.description) entry.description = opts.description;
  if (opts.folder) entry.folder = opts.folder;
  if (opts.timeoutSeconds !== undefined) entry.timeoutSeconds = opts.timeoutSeconds;
  const d = decideCommandEntry(name, entry, root);
  if (typeof d === 'string') return d;
  const probe = [run[0]!, ...run.slice(1).map((a) => a.replace(PLACEHOLDER_RE, 'x'))].join(' ');
  const covered = redirectFor(probe);
  if (covered) return `"${run.join(' ')}" is already covered by ${covered.tool}. ${covered.hint}`;
  writeConfig(root, { ...config, commands: { ...existing, [name]: entry } });
  return d;
}

/** Remove a declared command; a string is the refusal. */
export function removeCommandTool(root: string, name: string): true | string {
  const cfg = readConfig(root);
  if (typeof cfg === 'string') return `${cfg} Fix it first; nothing was changed.`;
  const section = cfg?.commands;
  if (!cfg || !section || typeof section !== 'object' || Array.isArray(section) || (section as Record<string, unknown>)[name] === undefined) {
    return `No command named ${name} is declared.`;
  }
  const rest = { ...(section as Record<string, unknown>) };
  delete rest[name];
  writeConfig(root, { ...cfg, commands: rest });
  return true;
}
