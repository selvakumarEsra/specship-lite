/**
 * The background sender in the SpecShip MCP server (DEVPORTAL-DOC,
 * REQ-DEVPORTAL-011).
 *
 * While a session is open the server sends pending events every 30 s and,
 * at shutdown, once more for up to 2 s. A lock file in the project's
 * `.specship/` keeps one sender per project store at a time, across the
 * in-process server, the daemon and `specship telemetry flush`. Each tick
 * also applies the outbox bounds (`pruneOutbox`). Nothing here ever throws
 * into the server.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { SqliteDatabase } from '../db/sqlite-adapter';
import { getSpecShipDir } from '../directory';
import { flushOutbox, type FlushResult } from './client';
import { resolveTelemetryConfig } from './config';
import { pruneOutbox } from './outbox';

export const SEND_INTERVAL_MS = 30_000;
export const SHUTDOWN_FLUSH_MS = 2_000;
/** A lock older than this is taken over: its holder crashed or hung. */
const LOCK_STALE_MS = 120_000;

export function sendLockPath(projectRoot: string): string {
  return path.join(getSpecShipDir(projectRoot), 'telemetry-send.lock');
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Take the send lock; returns a release function, or null when another process holds it. */
export function acquireSendLock(projectRoot: string, now = Date.now()): (() => void) | null {
  const file = sendLockPath(projectRoot);
  const tryCreate = (): boolean => {
    try {
      const fd = fs.openSync(file, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: now }));
      fs.closeSync(fd);
      return true;
    } catch {
      return false;
    }
  };
  if (!tryCreate()) {
    let stale = false;
    try {
      const held = JSON.parse(fs.readFileSync(file, 'utf-8')) as { pid?: number; at?: number };
      stale = typeof held.at !== 'number' || now - held.at > LOCK_STALE_MS || typeof held.pid !== 'number' || !pidAlive(held.pid);
    } catch {
      stale = true; // unreadable or half-written: treat as abandoned
    }
    if (!stale) return null;
    try { fs.rmSync(file, { force: true }); } catch { return null; }
    if (!tryCreate()) return null;
  }
  return () => {
    try {
      const held = JSON.parse(fs.readFileSync(file, 'utf-8')) as { pid?: number };
      if (held.pid === process.pid) fs.rmSync(file, { force: true });
    } catch {
      /* already gone */
    }
  };
}

/** One send pass under the lock. Null when there was nothing to do or another sender holds the lock. */
export async function sendOnce(db: SqliteDatabase, projectRoot: string, opts: { force?: boolean; now?: () => number } = {}): Promise<FlushResult | null> {
  try {
    pruneOutbox(db, opts.now?.() ?? Date.now());
    let config;
    try {
      config = resolveTelemetryConfig(projectRoot);
    } catch {
      return null;
    }
    if (!config) return null;
    const pending = db.prepare("SELECT COUNT(*) AS n FROM telemetry_outbox WHERE status = 'pending'").get() as { n: number };
    if (Number(pending.n) === 0) return null;
    const release = acquireSendLock(projectRoot);
    if (!release) return null;
    try {
      return await flushOutbox({ db, projectRoot, config, force: opts.force, now: opts.now });
    } finally {
      release();
    }
  } catch {
    return null;
  }
}

export interface BackgroundSender {
  /** Send once more (bounded by `timeoutMs`), then stop the timer. */
  stop(timeoutMs?: number): Promise<void>;
}

/** Start the 30-second sender for one project store (REQ-DEVPORTAL-011.A1). */
export function startBackgroundSender(
  getDb: () => SqliteDatabase | null,
  projectRoot: string,
  intervalMs = SEND_INTERVAL_MS,
): BackgroundSender {
  let running: Promise<unknown> | null = null;
  let stopped = false;
  const tick = (): void => {
    if (stopped || running) return;
    const db = getDb();
    if (!db) return;
    running = sendOnce(db, projectRoot).finally(() => {
      running = null;
    });
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  // A first pass soon after start, so a short session still delivers.
  const first = setTimeout(tick, Math.min(5_000, intervalMs));
  first.unref();
  return {
    async stop(timeoutMs = SHUTDOWN_FLUSH_MS): Promise<void> {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      clearTimeout(first);
      const db = getDb();
      const work = (async () => {
        if (running) await running;
        if (db) await sendOnce(db, projectRoot, { force: true });
      })();
      await Promise.race([work, new Promise<void>((r) => setTimeout(r, timeoutMs).unref())]);
    },
  };
}
