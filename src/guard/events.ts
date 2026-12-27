/**
 * Local guard event log (GUARD-DOC, REQ-GUARD-011): every denial, bypass and
 * `guard_error` is one JSON line in `.specship/session/guard-events.jsonl`, so
 * denials per rule and bypasses can be counted. Metadata only — never a
 * prompt, a file's contents or a command line.
 *
 * Each event is also queued in the project's telemetry outbox as
 * `specship.guard/1` (REQ-GUARD-016), so fleet dashboards count denials per
 * rule, bypasses and guard errors. Queuing fails open and never creates a
 * store.
 */

import * as fs from 'fs';
import * as path from 'path';
import { DatabaseConnection, getDatabasePath } from '../db';
import { emitEvent } from '../telemetry/emit';

export interface GuardEvent {
  type: 'deny' | 'guard_error' | 'bypass' | 'bypass_used';
  rule?: string;
  tool?: string;
  state?: string;
  /** Short, fixed-vocabulary detail (e.g. an error class). */
  detail?: string;
  at?: string;
}

export function guardEventsPath(projectRoot: string): string {
  return path.join(projectRoot, '.specship', 'session', 'guard-events.jsonl');
}

/** Append one event; never throws (a log failure must not change a decision). */
export function appendGuardEvent(projectRoot: string, event: GuardEvent): void {
  try {
    const file = guardEventsPath(projectRoot);
    if (!fs.existsSync(path.join(projectRoot, '.specship'))) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line: GuardEvent = {
      type: event.type,
      ...(event.rule ? { rule: event.rule } : {}),
      ...(event.tool ? { tool: event.tool.slice(0, 80) } : {}),
      ...(event.state ? { state: event.state } : {}),
      ...(event.detail ? { detail: event.detail.slice(0, 120) } : {}),
      at: event.at ?? new Date().toISOString(),
    };
    fs.appendFileSync(file, JSON.stringify(line) + '\n');
  } catch {
    /* fail open */
  }
  queueGuardTelemetry(projectRoot, event);
}

/** The `specship.guard/1` payload for an event: fixed fields, no free text (REQ-GUARD-016.A2). */
export function guardTelemetryPayload(event: GuardEvent): Record<string, unknown> {
  const payload: Record<string, unknown> = { event: event.type };
  if (event.rule) payload.rule = event.rule;
  if (event.tool) payload.tool = event.tool.slice(0, 80);
  if (event.state) payload.state = event.state;
  if (event.type === 'guard_error') {
    const d = event.detail ?? '';
    payload.error_class = /^malformed/.test(d) ? 'malformed-payload' : /^over budget/.test(d) ? 'over-budget' : 'exception';
  }
  return payload;
}

/** Queue the event in the outbox when the project has a store; never throws, never creates one. */
export function queueGuardTelemetry(projectRoot: string, event: GuardEvent): void {
  try {
    const dbPath = getDatabasePath(projectRoot);
    if (!fs.existsSync(dbPath)) return;
    const conn = DatabaseConnection.open(dbPath);
    try {
      emitEvent(conn.getDb(), projectRoot, { schema: 'specship.guard/1', payload: guardTelemetryPayload(event) });
    } finally {
      conn.close();
    }
  } catch {
    /* fail open: telemetry never changes a guard decision */
  }
}

export function readGuardEvents(projectRoot: string): GuardEvent[] {
  try {
    return fs
      .readFileSync(guardEventsPath(projectRoot), 'utf-8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as GuardEvent);
  } catch {
    return [];
  }
}
