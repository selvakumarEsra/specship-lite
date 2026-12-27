/**
 * Nexus endpoints and credentials (BASE-DOC REQ-BASE-004).
 *
 * The connector credential pattern (CONN-DOC REQ-CONN-001): one owner-only
 * file, `~/.specship/nexus.json` (overridable with `SPECSHIP_NEXUS_CONFIG`
 * so tests never touch the real home), each field overridable by a
 * `SPECSHIP_NEXUS_*` environment variable. Requests go through the shared
 * guarded transport, so the host lock, redirect refusal, time limit, custom
 * CA and secret redaction are the Phase 6 code, not a copy.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeJsonFile } from '../installer/targets/shared';
import { resolveRequestUrl } from '../connectors/http';

export const NEXUS_ECOSYSTEMS = ['npm', 'maven', 'pypi', 'go'] as const;
export type NexusEcosystem = (typeof NEXUS_ECOSYSTEMS)[number];

export interface NexusFileConfig {
  baseUrl?: string;
  user?: string;
  token?: string;
  /** Repository per ecosystem: a path under `baseUrl` or an absolute URL on its host. */
  repositories?: Partial<Record<NexusEcosystem, string>>;
  caCertPath?: string;
  insecureTls?: boolean;
  timeoutMs?: number;
}

export interface NexusSettings {
  baseUrl?: string;
  user?: string;
  token?: string;
  repositories: Partial<Record<NexusEcosystem, string>>;
  caCertPath?: string;
  insecureTls: boolean;
  timeoutMs?: number;
}

export class NexusConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NexusConfigError';
  }
}

export function nexusConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.SPECSHIP_NEXUS_CONFIG || path.join(os.homedir(), '.specship', 'nexus.json');
}

/** The saved file; null when absent; an error (never naming a secret) when malformed. */
export function loadNexusConfig(env: NodeJS.ProcessEnv = process.env): NexusFileConfig | null {
  const file = nexusConfigPath(env);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as NexusFileConfig;
  } catch {
    throw new NexusConfigError(`Nexus config at ${file} is not a JSON object. Re-run "specship nexus connect".`);
  }
}

/** Merge a patch into the owner-only file (mode 0600) and return its path. */
export function saveNexusConfig(patch: NexusFileConfig, env: NodeJS.ProcessEnv = process.env): string {
  const file = nexusConfigPath(env);
  let current: NexusFileConfig = {};
  try {
    current = loadNexusConfig(env) ?? {};
  } catch {
    current = {};
  }
  const merged: NexusFileConfig = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || k === 'repositories') continue;
    (merged as Record<string, unknown>)[k] = v;
  }
  if (patch.repositories) {
    merged.repositories = { ...(current.repositories ?? {}) };
    for (const [k, v] of Object.entries(patch.repositories)) if (v) merged.repositories[k as NexusEcosystem] = v;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeJsonFile(file, merged);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best-effort on platforms without POSIX modes */
  }
  return file;
}

/** Effective settings: env over the file, field by field. */
export function resolveNexusSettings(env: NodeJS.ProcessEnv = process.env): NexusSettings {
  const file = loadNexusConfig(env) ?? {};
  const e = (k: string): string | undefined => {
    const v = env[`SPECSHIP_NEXUS_${k}`];
    return v === undefined || v === '' ? undefined : v;
  };
  const repositories: Partial<Record<NexusEcosystem, string>> = {};
  for (const eco of NEXUS_ECOSYSTEMS) {
    const v = e(eco.toUpperCase()) ?? file.repositories?.[eco];
    if (v) repositories[eco] = v;
  }
  const insecure = e('INSECURE_TLS');
  const timeout = e('TIMEOUT_MS');
  return {
    baseUrl: e('BASE_URL') ?? file.baseUrl,
    user: e('USER') ?? file.user,
    token: e('TOKEN') ?? file.token,
    repositories,
    caCertPath: e('CA_CERT') ?? file.caCertPath,
    insecureTls: insecure !== undefined ? insecure === '1' || insecure.toLowerCase() === 'true' : Boolean(file.insecureTls),
    timeoutMs: timeout && Number.isFinite(Number(timeout)) ? Number(timeout) : file.timeoutMs,
  };
}

/**
 * The absolute URL of an ecosystem's repository, held to the base URL's host
 * (the host lock). `{ error }` names why it cannot be used; it never carries
 * a credential.
 */
export function repositoryUrl(settings: NexusSettings, ecosystem: NexusEcosystem): { url: string } | { error: string } {
  const repo = settings.repositories[ecosystem];
  if (!repo) return { error: `no ${ecosystem} repository configured` };
  const isAbsolute = /^[a-z][a-z0-9+.-]*:/i.test(repo);
  const base = settings.baseUrl ?? (isAbsolute ? safeOrigin(repo) : undefined);
  if (!base) return { error: `no Nexus base URL configured for the ${ecosystem} repository "${repo}"` };
  const resolved = resolveRequestUrl(base, repo);
  if (resolved.refused) return { error: `host lock: ${ecosystem} repository refused — ${resolved.reason}` };
  return { url: resolved.url.replace(/\/+$/, '') };
}

function safeOrigin(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** The Authorization header for these settings, or undefined for anonymous access. */
export function nexusAuthHeader(settings: NexusSettings): string | undefined {
  if (!settings.token) return undefined;
  if (settings.user) return `Basic ${Buffer.from(`${settings.user}:${settings.token}`).toString('base64')}`;
  return `Bearer ${settings.token}`;
}
