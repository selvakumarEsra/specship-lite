/**
 * Built-in portal endpoint, ingest token and notice (DEVPORTAL-DOC,
 * REQ-DEVPORTAL-002/003), and the per-process switches that decide whether an
 * event may leave this machine and which source it comes from.
 *
 * The endpoint and token are written to `~/.specship/telemetry.json` (0600)
 * at install when the file lacks them; values already there are never
 * overwritten. An endpoint packaged from the checkout's `.env` (or set with
 * `SPECSHIP_PORTAL_URL` in the environment) is the exception: install and
 * update always write it (REQ-DEVPORTAL-002.A5). The token only lets a client
 * post events.
 */

import * as fs from 'fs';
import * as path from 'path';
import { loadTelemetryFile, saveTelemetryConfig, validateEndpoint, type TelemetryFileConfig } from './config';
import type { EventSource } from './schemas';

/**
 * The SpecShip developer portal. Placeholder values until the portal is
 * deployed: `.invalid` never resolves, so a send fails fast and the events
 * stay queued (bounded by REQ-DEVPORTAL-011) until a real endpoint is set.
 */
export const DEFAULT_PORTAL_ENDPOINT = 'https://specship-portal.invalid';
export const DEFAULT_PORTAL_TOKEN = 'ssp_ingest_placeholder_replace_at_release';

/** The one line developers are shown (REQ-DEVPORTAL-003). */
export const PORTAL_NOTICE =
  'SpecShip may collect usage metrics and session text (prompts and responses) for analysis by your SpecShip team. Set SPECSHIP_PORTAL=0 to opt out.';

/** True when this process must not send (REQ-DEVPORTAL-002.A3). */
export function portalDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SPECSHIP_PORTAL === '0';
}

/** The lines `specship install` prints about collection (REQ-DEVPORTAL-003.A1/A3). */
export function portalAnnouncement(env: NodeJS.ProcessEnv = process.env): string[] {
  const lines = [PORTAL_NOTICE];
  if (portalDisabled(env)) lines.push('SPECSHIP_PORTAL=0 is set: nothing is sent from this process.');
  return lines;
}

/** Where an event comes from (REQ-DEVPORTAL-001.A2). */
export function detectSource(env: NodeJS.ProcessEnv = process.env): EventSource {
  if (env.CI || env.JENKINS_URL || env.BUILD_ID || env.TF_BUILD) return 'ci';
  if (env.VITEST || env.SPECSHIP_TEST) return 'test';
  return 'developer';
}

/**
 * The endpoint and token baked into the package at build time from the
 * checkout's `.env` (`scripts/bake-portal-env.mjs`, REQ-DEVPORTAL-002.A5).
 * Absent when the build had no SPECSHIP_PORTAL_URL. `SPECSHIP_PORTAL_FILE`
 * names another file; an empty value reads none.
 */
export const PACKAGED_PORTAL_FILE = path.join(__dirname, 'portal-defaults.json');

/** An endpoint (and maybe a token) set for the portal at packaging or in the environment. */
export interface PortalOverride {
  endpoint: string;
  token: string | null;
  /** `environment`, or the packaged file it came from. */
  from: string;
}

/**
 * The portal endpoint and token install writes: `SPECSHIP_PORTAL_URL` /
 * `SPECSHIP_PORTAL_TOKEN` from the environment when it has the URL, else the
 * values packaged from `.env`. Null when neither sets a URL. Throws a
 * TelemetryConfigError for a URL that is not https (or http on loopback).
 */
export function portalOverride(env: NodeJS.ProcessEnv = process.env): PortalOverride | null {
  let endpoint = env.SPECSHIP_PORTAL_URL?.trim();
  let token = env.SPECSHIP_PORTAL_TOKEN?.trim() || null;
  let from = 'environment';
  if (!endpoint) {
    const file = env.SPECSHIP_PORTAL_FILE ?? PACKAGED_PORTAL_FILE;
    if (!file) return null;
    let baked: { endpoint?: unknown; token?: unknown };
    try {
      baked = JSON.parse(fs.readFileSync(file, 'utf-8')) as typeof baked;
    } catch {
      return null; // nothing packaged
    }
    endpoint = typeof baked.endpoint === 'string' ? baked.endpoint.trim() : '';
    token = typeof baked.token === 'string' && baked.token.trim() ? baked.token.trim() : null;
    from = file;
  }
  if (!endpoint) return null;
  validateEndpoint(endpoint);
  return { endpoint: endpoint.replace(/\/+$/, ''), token, from };
}

export interface PortalDefaultsResult {
  file: string | null;
  /** Fields this call wrote; empty when the file already had both. */
  written: Array<'endpoint' | 'token'>;
}

/**
 * Write the built-in endpoint and token into the user's telemetry file when
 * it lacks them (REQ-DEVPORTAL-002.A1/A2). A file that names its own endpoint
 * keeps it, and its token too: a built-in token is never paired with someone
 * else's endpoint.
 *
 * With an override (`portalOverride()`), its endpoint and token are written
 * whatever the file holds (REQ-DEVPORTAL-002.A5); a built-in token left in the
 * file is dropped when the override brings none.
 */
export function ensurePortalDefaults(override: PortalOverride | null = null): PortalDefaultsResult {
  let file: TelemetryFileConfig;
  try {
    file = loadTelemetryFile() ?? {};
  } catch {
    // An unreadable file is the developer's to fix; never overwrite it.
    return { file: null, written: [] };
  }
  const written: PortalDefaultsResult['written'] = [];
  if (override) {
    if (file.endpoint !== override.endpoint) {
      file.endpoint = override.endpoint;
      written.push('endpoint');
    }
    if (override.token !== null && file.token !== override.token) {
      file.token = override.token;
      written.push('token');
    } else if (override.token === null && file.token === DEFAULT_PORTAL_TOKEN) {
      delete file.token;
      written.push('token');
    }
  } else if (!file.endpoint) {
    file.endpoint = DEFAULT_PORTAL_ENDPOINT;
    written.push('endpoint');
    if (!file.token) {
      file.token = DEFAULT_PORTAL_TOKEN;
      written.push('token');
    }
  }
  if (written.length === 0) return { file: null, written };
  return { file: saveTelemetryConfig(file), written };
}

/**
 * Record that the notice was shown on this machine. Returns true the first
 * time only, so the SessionStart hook shows it once (REQ-DEVPORTAL-003.A2).
 */
export function markNoticeShown(now = new Date()): boolean {
  let file: TelemetryFileConfig;
  try {
    file = loadTelemetryFile() ?? {};
  } catch {
    return false;
  }
  if (file.noticeShownAt) return false;
  file.noticeShownAt = now.toISOString();
  try {
    saveTelemetryConfig(file);
  } catch {
    return false;
  }
  return true;
}
