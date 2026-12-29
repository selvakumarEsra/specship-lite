/**
 * `specship.cli/1` (USAGE-DOC, REQ-USAGE-005): one event per `specship`
 * command run in an initialised SpecShip project, so work not done through
 * the agent still counts as activity. The command path only, never its
 * arguments.
 *
 * Not recorded: `telemetry …` (the sender must never record itself) and the
 * internal hooks the agent host runs on every tool call or session event —
 * they are SpecShip's plumbing, not the developer's commands.
 */

import * as path from 'path';
import { DatabaseConnection, getDatabasePath } from '../db';
import { findNearestSpecShipRoot } from '../directory';
import { isAgentShell } from '../activation/hook-output';
import { emitEvent } from './emit';
import { collectionEnabled } from './config';

/** Top-level commands never recorded. */
export const CLI_CAPTURE_SKIP: ReadonlySet<string> = new Set([
  'telemetry', 'guard', 'spec-nudge', 'steer-nudge', 'search-intercept', 'serve', 'hook', 'auto-sync',
]);

/** Whether a command path (`sync`, `workflow run`) is recorded. */
export function recordsCommand(commandPath: string): boolean {
  const top = commandPath.split(' ')[0] ?? '';
  return top !== '' && !CLI_CAPTURE_SKIP.has(top);
}

/** Record one finished command. Never throws: a command's outcome never depends on telemetry. */
export function recordCliCommand(
  commandPath: string,
  startedAt: number,
  exitCode: number,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; now?: number } = {},
): boolean {
  try {
    if (!recordsCommand(commandPath) || !collectionEnabled(opts.env ?? process.env)) return false;
    const root = findNearestSpecShipRoot(path.resolve(opts.cwd ?? process.cwd()));
    if (!root) return false;
    const now = opts.now ?? Date.now();
    let conn: DatabaseConnection | null = null;
    try {
      conn = DatabaseConnection.open(getDatabasePath(root));
      emitEvent(conn.getDb(), root, {
        schema: 'specship.cli/1',
        payload: {
          command: commandPath.slice(0, 256),
          started_at: new Date(startedAt).toISOString(),
          duration_ms: Math.max(0, Math.round(now - startedAt)),
          exit_code: Number.isInteger(exitCode) ? exitCode : 1,
          in_agent: isAgentShell(opts.env ?? process.env),
        },
        occurredAt: new Date(startedAt).toISOString(),
      });
    } finally {
      try { conn?.close(); } catch { /* closing */ }
    }
    return true;
  } catch {
    return false;
  }
}
