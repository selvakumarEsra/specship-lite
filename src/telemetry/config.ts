/**
 * Telemetry endpoint config + token (TELEM-DOC, REQ-TELEM-003).
 *
 * Same shape as the Jira connector: one owner-only file under `~/.specship/`
 * (`telemetry.json`, path overridable with `SPECSHIP_TELEMETRY_CONFIG` so tests
 * never touch the real home), per-field environment overrides for Jenkins
 * agents, and a credential placed in the repo's `specship.config.json` is
 * refused. No message built here ever contains the token.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeJsonFile } from '../installer/targets/shared';

export type TelemetryLevel = 'off' | 'team' | 'individual';
export const TELEMETRY_LEVELS: readonly TelemetryLevel[] = ['off', 'team', 'individual'];

/** On-disk shape of `~/.specship/telemetry.json`. */
export interface TelemetryFileConfig {
  endpoint?: string;
  token?: string;
  team?: string;
  /** The developer id; without one, events carry the repository's git user.email (REQ-DEVPORTAL-004). */
  developer?: string;
  /** A local ceiling: can lower the central level, never raise it. */
  level?: TelemetryLevel;
  /** COLLECT-DOC: false turns every capture and send off; absent means on. */
  collect?: boolean;
  caCertPath?: string;
  insecureTls?: boolean;
  /** When the one-line notice was first shown on this machine (REQ-DEVPORTAL-003). */
  noticeShownAt?: string;
}

/** Effective config after env overrides. */
export interface TelemetryConfig {
  endpoint: string;
  token: string;
  team: string | null;
  developer: string | null;
  localLevel: TelemetryLevel | null;
  caCertPath?: string;
  insecureTls: boolean;
}

export class TelemetryConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TelemetryConfigError';
  }
}

export function telemetryConfigPath(): string {
  return process.env.SPECSHIP_TELEMETRY_CONFIG ?? path.join(os.homedir(), '.specship', 'telemetry.json');
}

export function loadTelemetryFile(): TelemetryFileConfig | null {
  const file = telemetryConfigPath();
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as TelemetryFileConfig;
  } catch {
    throw new TelemetryConfigError(
      `Telemetry config at ${file} is not a JSON object. Re-run "specship telemetry configure".`,
    );
  }
}

/** Where the collection switch came from (REQ-COLLECT-001). */
export type CollectSource = 'env' | 'file' | 'default';

/**
 * Whether telemetry is collected in this process (REQ-COLLECT-001):
 * SPECSHIP_TELEMETRY_COLLECT, then `collect` in telemetry.json, then on.
 * An unreadable file never turns collection off by accident: it falls to the
 * default, as every other telemetry read does.
 */
export function collectionState(env: NodeJS.ProcessEnv = process.env): { enabled: boolean; source: CollectSource } {
  const v = env.SPECSHIP_TELEMETRY_COLLECT?.trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'on') return { enabled: true, source: 'env' };
  if (v === '0' || v === 'false' || v === 'off') return { enabled: false, source: 'env' };
  try {
    const file = loadTelemetryFile();
    if (file && typeof file.collect === 'boolean') return { enabled: file.collect, source: 'file' };
  } catch {
    /* unreadable: the default */
  }
  return { enabled: true, source: 'default' };
}

/** True while telemetry is collected (REQ-COLLECT-001). */
export function collectionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return collectionState(env).enabled;
}

/** Write `collect` to telemetry.json, keeping every other key (REQ-COLLECT-002). */
export function setCollection(enabled: boolean): string {
  const file = loadTelemetryFile() ?? {};
  file.collect = enabled;
  return saveTelemetryConfig(file);
}

/** Write the user-level file with mode 0600 (REQ-TELEM-003.A1). */
export function saveTelemetryConfig(config: TelemetryFileConfig): string {
  const file = telemetryConfigPath();
  writeJsonFile(file, config as unknown as Record<string, unknown>);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best-effort on platforms without POSIX perms */
  }
  return file;
}

/**
 * Refuse a credential in the repo's `specship.config.json`
 * (REQ-TELEM-003.A2). The message names the file, never the value.
 */
export function assertNoRepoCredential(projectRoot: string | null | undefined): void {
  if (!projectRoot) return;
  const file = path.join(projectRoot, 'specship.config.json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return;
  }
  const t = (parsed as { telemetry?: unknown })?.telemetry;
  if (t && typeof t === 'object' && !Array.isArray(t)) {
    const keys = Object.keys(t as object);
    if (keys.some((k) => /token|secret|password|credential/i.test(k))) {
      throw new TelemetryConfigError(
        `${file} holds a telemetry credential. Credentials never go in the repo: remove it and run ` +
          '"specship telemetry configure" (or set SPECSHIP_TELEMETRY_TOKEN on the build agent).',
      );
    }
  }
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

/** Validate an endpoint URL: https, or http on loopback only (REQ-TELEM-003.A3). */
export function validateEndpoint(endpoint: string): URL {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new TelemetryConfigError(`Telemetry endpoint "${endpoint}" is not a URL.`);
  }
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return url;
  throw new TelemetryConfigError(
    `Telemetry endpoint must use https (plain http is allowed only for localhost); got ${url.protocol}//${url.host}.`,
  );
}

function normalizeLevel(v: string | undefined): TelemetryLevel | null {
  if (v === undefined || v === '') return null;
  if ((TELEMETRY_LEVELS as readonly string[]).includes(v)) return v as TelemetryLevel;
  throw new TelemetryConfigError(`Unknown telemetry level "${v}". Use off, team or individual.`);
}

/**
 * Effective config: env over file, per field. Returns null when no endpoint is
 * configured (telemetry is simply off — not an error).
 */
export function resolveTelemetryConfig(projectRoot?: string | null): TelemetryConfig | null {
  assertNoRepoCredential(projectRoot);
  const file = loadTelemetryFile();
  const env = process.env;
  const endpoint = env.SPECSHIP_TELEMETRY_ENDPOINT || file?.endpoint;
  if (!endpoint) return null;
  validateEndpoint(endpoint);
  const token = env.SPECSHIP_TELEMETRY_TOKEN || file?.token;
  if (!token) {
    throw new TelemetryConfigError(
      'Telemetry endpoint is set but no token is. Run "specship telemetry configure" or set SPECSHIP_TELEMETRY_TOKEN.',
    );
  }
  const insecureEnv = env.SPECSHIP_TELEMETRY_INSECURE_TLS;
  return {
    endpoint: endpoint.replace(/\/+$/, ''),
    token,
    team: env.SPECSHIP_TELEMETRY_TEAM || file?.team || null,
    developer: env.SPECSHIP_TELEMETRY_DEVELOPER || file?.developer || null,
    localLevel: normalizeLevel(env.SPECSHIP_TELEMETRY_LEVEL ?? file?.level),
    caCertPath: env.SPECSHIP_TELEMETRY_CA_CERT || file?.caCertPath,
    insecureTls:
      insecureEnv !== undefined ? insecureEnv === '1' || insecureEnv.toLowerCase() === 'true' : Boolean(file?.insecureTls),
  };
}

/** Remove every occurrence of the token from a message (defence in depth). */
export function redactToken(text: string, token: string | undefined | null): string {
  if (!token) return text;
  return text.split(token).join('[redacted]');
}
