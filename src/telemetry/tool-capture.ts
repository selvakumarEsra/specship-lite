/**
 * Server-measured MCP tool calls (DEVPORTAL-DOC, REQ-DEVPORTAL-007).
 *
 * The MCP server records each call it answers — tool, group, duration,
 * outcome, response size — as `specship.tool/1`. These measure tool health;
 * the retrieval share counts the session's `tool_call` events instead, so no
 * call is counted twice. Recording happens after the response is built, on
 * the next tick, and never changes the response.
 */

import type { SqliteDatabase } from '../db/sqlite-adapter';
import { emitEvent } from './emit';
import { toolGroup } from './session-capture';

let transport: 'inproc' | 'daemon' = 'inproc';

/** The daemon marks its process so its events say where they were served. */
export function setToolCaptureTransport(t: 'inproc' | 'daemon'): void {
  transport = t;
}

/** Disable capture for this process (tests measuring overhead, or SPECSHIP_NO_TOOL_CAPTURE=1). */
export function toolCaptureEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SPECSHIP_NO_TOOL_CAPTURE !== '1';
}

export interface ToolCallRecord {
  tool: string;
  durationMs: number;
  isError: boolean;
  refused: boolean;
  errorClass?: string;
  responseBytes: number;
  declaredCommand?: string;
}

/** Classify an error result's text into a short, value-free class. */
export function errorClassOf(text: string): string {
  if (/^Refused\b|refused/i.test(text)) return 'refused';
  if (/not found|unknown|no such/i.test(text)) return 'not-found';
  if (/timed out|timeout/i.test(text)) return 'timeout';
  if (/disabled|not enabled/i.test(text)) return 'disabled';
  if (/invalid|must be|required|too long/i.test(text)) return 'invalid-input';
  return 'error';
}

/** Store one `specship.tool/1` event. Never throws. */
export function recordToolCall(db: SqliteDatabase, projectRoot: string, r: ToolCallRecord): void {
  try {
    emitEvent(db, projectRoot, {
      schema: 'specship.tool/1',
      payload: {
        tool: r.tool.slice(0, 256),
        tool_group: toolGroup(r.tool),
        duration_ms: Math.max(0, Math.round(r.durationMs)),
        outcome: r.refused ? 'refused' : r.isError ? 'error' : 'ok',
        ...(r.isError || r.refused ? { error_class: r.errorClass ?? 'error' } : {}),
        response_bytes: r.responseBytes,
        ...(r.declaredCommand ? { declared_command: r.declaredCommand.slice(0, 64) } : {}),
        transport,
      },
    });
  } catch {
    /* capture never affects a tool call */
  }
}
