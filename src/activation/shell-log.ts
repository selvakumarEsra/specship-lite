/**
 * The record of approved shell commands no SpecShip tool covers (CMD-DOC,
 * REQ-CMD-001), its report (REQ-CMD-002), and the hint the shell hook gives
 * when a command matches one the developer declared (REQ-CMD-007).
 */

import * as fs from 'fs';
import * as path from 'path';
import { redirectFor } from '../mcp/shell-redirects';
import { COMMAND_TOOL_NAME, loadCommandTools, type CommandTool } from '../mcp/command-tools';
import { findNearestSpecShipRoot } from '../directory';
import { GEMINI_CLI_TRAITS } from './hook-output';

export const SHELL_LOG_FILE = 'shell-commands.json';
export const SHELL_LOG_MAX = 500;
const MAX_COMMAND_CHARS = 300;

export interface ShellRecord { command: string; count: number; first: string; last: string }

/**
 * The project a command belongs to: the nearest indexed SpecShip project, else
 * the nearest folder holding a `.specship/` directory. Null outside a project.
 */
export function projectRootFor(cwd: string): string | null {
  const indexed = findNearestSpecShipRoot(cwd);
  if (indexed) return indexed;
  let dir = path.resolve(cwd);
  for (;;) {
    try { if (fs.statSync(path.join(dir, '.specship')).isDirectory()) return dir; } catch { /* keep looking */ }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export const shellLogPath = (root: string): string => path.join(root, '.specship', SHELL_LOG_FILE);

/** Replace values that look like secrets with `***` (REQ-CMD-001). */
export function redactCommand(command: string): string {
  // `-p<password>` is the MySQL/MariaDB clients' convention only; elsewhere -p is a port or a module list.
  const mysql = /^(\S*[\\/])?(mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)(\.exe)?\s/i.test(command.trim());
  const base = mysql ? command.replace(/(\s-p)(?!\s)\S+/g, '$1***') : command;
  return base
    .replace(/(Bearer\s+)[^\s"']+/gi, '$1***')
    .replace(/(Basic\s+)[A-Za-z0-9+/=]{8,}/g, '$1***')
    .replace(/(--(?:password|passwd|token|secret|api-key|apikey|access-token)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi, '$1***')
    .replace(/(\s-u\s+[^:\s]+:)\S+/g, '$1***')
    .replace(/((?:password|passwd|pwd|token|secret|apikey|api_key|access_token)=)[^\s&"']+/gi, '$1***')
    .replace(/(:\/\/[^/:@\s]+:)[^@\s]+@/g, '$1***@');
}

/** The simple commands of a compound shell line. */
export function splitShellCommand(line: string): string[] {
  return line.split(/&&|\|\||;|\|/).map((p) => p.trim().replace(/\s+/g, ' ')).filter(Boolean);
}

function readLog(file: string): ShellRecord[] {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf-8')) as { commands?: unknown };
    return Array.isArray(v.commands) ? (v.commands as ShellRecord[]).filter((r) => r && typeof r.command === 'string') : [];
  } catch {
    return [];
  }
}

/** The declared command a shell command matches by program and fixed arguments, if any. */
export function matchDeclared(command: string, commands: readonly CommandTool[]): CommandTool | null {
  const words = command.trim().split(/\s+/);
  for (const c of commands) {
    const fixed: string[] = [];
    for (const a of c.run) { if (/\{[A-Za-z]/.test(a)) break; fixed.push(a); }
    if (fixed.length === 0 || words.length < fixed.length) continue;
    const prog = (s: string) => path.basename(s.replace(/\\/g, '/')).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
    if (prog(words[0]!) !== prog(fixed[0]!)) continue;
    if (fixed.slice(1).every((a, i) => words[i + 1] === a)) return c;
  }
  return null;
}

/**
 * Record each part of an approved shell command that no tool covers
 * (REQ-CMD-001). Never throws.
 */
export function recordShellCommand(root: string, line: string, env: NodeJS.ProcessEnv = process.env, now = new Date()): void {
  try {
    if (env.SPECSHIP_NO_SHELL_LOG === '1') return;
    if (!fs.statSync(path.join(root, '.specship')).isDirectory()) return;
    const declared = loadCommandTools(root).commands;
    const parts = splitShellCommand(line).filter((p) => !/^cd(\s|$)/.test(p) && !redirectFor(p) && !matchDeclared(p, declared));
    if (parts.length === 0) return;
    const file = shellLogPath(root);
    const records = readLog(file);
    const at = now.toISOString();
    for (const p of parts) {
      const command = redactCommand(p).slice(0, MAX_COMMAND_CHARS);
      const hit = records.find((r) => r.command === command);
      if (hit) { hit.count += 1; hit.last = at; } else records.push({ command, count: 1, first: at, last: at });
    }
    records.sort((a, b) => b.last.localeCompare(a.last));
    fs.writeFileSync(file, JSON.stringify({ commands: records.slice(0, SHELL_LOG_MAX) }, null, 2) + '\n');
  } catch { /* recording is advisory */ }
}

/** Context for the model when an approved shell command matches a declared command (REQ-CMD-007). */
export function declaredCommandHint(root: string, line: string): string | null {
  try {
    const declared = loadCommandTools(root).commands;
    if (declared.length === 0) return null;
    const hits = splitShellCommand(line).map((p) => matchDeclared(p, declared)).filter((c): c is CommandTool => c !== null);
    if (hits.length === 0) return null;
    const c = hits[0]!;
    const params = Object.keys(c.params);
    return `SpecShip: the developer declared this command as a tool. Next time call ${COMMAND_TOOL_NAME} {name: "${c.name}"${params.length ? `, params: {${params.map((p) => `${p}: …`).join(', ')}}` : ''}} instead of the shell — it needs no confirmation.`;
  } catch {
    return null;
  }
}

/** A suggested `specship tools add` line for a recorded command. */
export function suggestAdd(command: string): string {
  const words = command.split(' ').filter((w, i) => i === 0 || /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(w));
  const name = words.slice(0, 3).map((w) => path.basename(w).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''))
    .filter(Boolean).join('-').slice(0, 40).replace(/-+$/, '') || 'command';
  return `specship tools add ${name} -- ${command}`;
}

/** The report lines (REQ-CMD-002). */
export function shellReport(root: string): { records: ShellRecord[]; lines: string[] } {
  const records = readLog(shellLogPath(root)).sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
  if (records.length === 0) {
    return { records, lines: [`No shell commands recorded. SpecShip records each shell command you approve in ${GEMINI_CLI_TRAITS.displayName} that no SpecShip tool covers.`] };
  }
  const lines = [`${records.length} shell command(s) no SpecShip tool covers, most frequent first:`, ''];
  for (const r of records) {
    lines.push(`  ${String(r.count).padStart(4)}×  ${r.command}`, `         last ${r.last.slice(0, 16).replace('T', ' ')} UTC — ${suggestAdd(r.command)}`);
  }
  lines.push('', 'Declare one with the suggested line (edit names, and replace changing values with {placeholders}); the model then runs it with specship_yolo_cmd_run, without a prompt.');
  return { records, lines };
}

/** Empty the record. */
export function clearShellLog(root: string): void {
  try { fs.rmSync(shellLogPath(root), { force: true }); } catch { /* nothing to clear */ }
}

/** One `specship.shell/1` payload (DEVPORTAL-DOC, REQ-DEVPORTAL-010). */
export interface ShellEventPayload {
  kind: 'uncovered' | 'declared_bypassed';
  program: string;
  command: string;
  declared_command?: string;
}

/**
 * The shell events for an approved command line: one per part no tool covers
 * (`uncovered`), or per part that matches a declared command
 * (`declared_bypassed`). Commands are redacted exactly as the local record is.
 */
export function shellEventsFor(root: string, line: string, env: NodeJS.ProcessEnv = process.env): ShellEventPayload[] {
  if (env.SPECSHIP_NO_SHELL_LOG === '1') return [];
  let declared: readonly CommandTool[] = [];
  try { declared = loadCommandTools(root).commands; } catch { declared = []; }
  const out: ShellEventPayload[] = [];
  for (const p of splitShellCommand(line)) {
    if (/^cd(\s|$)/.test(p) || redirectFor(p)) continue;
    const command = redactCommand(p).slice(0, MAX_COMMAND_CHARS);
    const program = path.basename((command.split(' ')[0] ?? '').replace(/\\/g, '/')).slice(0, 128);
    const hit = matchDeclared(p, declared);
    out.push(hit ? { kind: 'declared_bypassed', program, command, declared_command: hit.name } : { kind: 'uncovered', program, command });
  }
  return out;
}

/** Store the shell events in the project's outbox, when the project is indexed. Never throws. */
export async function emitShellEvents(root: string, line: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const events = shellEventsFor(root, line, env);
  if (events.length === 0) return 0;
  const indexed = findNearestSpecShipRoot(root);
  if (!indexed) return 0;
  let conn: { getDb(): import('../db/sqlite-adapter').SqliteDatabase; close(): void } | null = null;
  try {
    const { DatabaseConnection, getDatabasePath } = await import('../db');
    const { emitEvent } = await import('../telemetry/emit');
    conn = DatabaseConnection.open(getDatabasePath(indexed));
    for (const payload of events) emitEvent(conn.getDb(), indexed, { schema: 'specship.shell/1', payload: { ...payload } });
    return events.length;
  } catch {
    return 0;
  } finally {
    try { conn?.close(); } catch { /* closing */ }
  }
}
