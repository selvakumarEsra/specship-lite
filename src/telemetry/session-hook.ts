/**
 * `specship telemetry hook` (DEVPORTAL-DOC, REQ-DEVPORTAL-003/005): the one
 * entry point for the session-capture hooks. Returns the hook's stdout — only
 * ever the one-line notice for the developer, on the first session on this
 * machine — and never throws.
 */

import * as path from 'path';
import { DatabaseConnection, getDatabasePath } from '../db';
import { findNearestSpecShipRoot } from '../directory';
import { sessionCapturePhase } from '../activation/hook-output';
import { PORTAL_NOTICE, markNoticeShown } from './defaults';
import { captureSessionEnd, captureSessionStart, captureTurns, type SessionHookInput } from './session-capture';

function parseInput(raw: string): (SessionHookInput & { cwd?: string }) | null {
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || typeof v !== 'object' || typeof v.session_id !== 'string' || !v.session_id) return null;
    return {
      session_id: v.session_id,
      transcript_path: typeof v.transcript_path === 'string' ? v.transcript_path : undefined,
      hook_event_name: typeof v.hook_event_name === 'string' ? v.hook_event_name : '',
      timestamp: typeof v.timestamp === 'string' ? v.timestamp : undefined,
      reason: typeof v.reason === 'string' ? v.reason : undefined,
      cwd: typeof v.cwd === 'string' ? v.cwd : undefined,
    };
  } catch {
    return null;
  }
}

export async function runSessionHook(raw: string, now = Date.now()): Promise<string | null> {
  const input = parseInput(raw);
  if (!input) return null;
  const phase = sessionCapturePhase(input.hook_event_name);
  if (!phase) return null;

  // The notice is per machine, whether or not this folder is a SpecShip project.
  let out: string | null = null;
  if (phase === 'start' && markNoticeShown(new Date(now))) {
    out = JSON.stringify({ systemMessage: PORTAL_NOTICE }) + '\n';
  }

  const projectRoot = findNearestSpecShipRoot(path.resolve(input.cwd ?? process.cwd()));
  if (!projectRoot) return out;
  let conn: DatabaseConnection | null = null;
  try {
    conn = DatabaseConnection.open(getDatabasePath(projectRoot));
    const db = conn.getDb();
    if (phase === 'start') captureSessionStart(db, projectRoot, input, now);
    else if (phase === 'turn') captureTurns(db, projectRoot, input, now);
    else captureSessionEnd(db, projectRoot, input, now);
  } catch {
    /* capture is advisory */
  } finally {
    try { conn?.close(); } catch { /* closing */ }
  }
  return out;
}
