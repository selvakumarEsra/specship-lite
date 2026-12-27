/**
 * Connector credentials and settings (CONN-DOC, REQ-CONN-001.A1/A2).
 *
 * One owner-only file per system under `~/.specship/` (`bitbucket.json`,
 * `jenkins.json`, `sonarqube.json`, `confluence.json`), overridable with `SPECSHIP_<SYS>_CONFIG`
 * so tests never touch the real home. `SPECSHIP_<SYS>_*` environment
 * variables override the file field by field (Jenkins agents). Non-secret
 * repository settings may live under `connectors.<system>` in
 * `specship.config.json`; its identity fields (project, repo, job,
 * projectKey, targetBranch) win, and a credential there is rejected.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeJsonFile } from '../installer/targets/shared';
import { ConnectorError, CONNECTOR_DISPLAY, type ConnectorSystem } from './types';

export interface ConnectorFileConfig {
  baseUrl?: string;
  token?: string;
  user?: string;
  project?: string;
  repo?: string;
  targetBranch?: string;
  job?: string;
  reports?: string[];
  projectKey?: string;
  /** Confluence space key (CONFL-DOC). */
  space?: string;
  /** Confluence page id new pages are created under (CONFL-DOC). */
  parentPage?: string;
  caCertPath?: string;
  insecureTls?: boolean;
  timeoutMs?: number;
}

export interface ConnectorSettings extends ConnectorFileConfig {
  system: ConnectorSystem;
  baseUrl: string;
  token: string;
  insecureTls: boolean;
}

/** Fields each system needs before it counts as configured. */
export const REQUIRED_FIELDS: Record<ConnectorSystem, Array<keyof ConnectorFileConfig>> = {
  bitbucket: ['baseUrl', 'token', 'project', 'repo'],
  jenkins: ['baseUrl', 'user', 'token', 'job'],
  sonarqube: ['baseUrl', 'token', 'projectKey'],
  confluence: ['baseUrl', 'token', 'space'],
};

/** Repository identity fields: `specship.config.json` wins for these. */
const IDENTITY_FIELDS = ['project', 'repo', 'job', 'projectKey', 'targetBranch', 'space', 'parentPage'] as const;

/** Keys that mark a credential; never allowed in the repo-committed config. */
const CREDENTIAL_KEY = /^(token|password|passwd|secret|pat|apitoken|api_token|accesstoken|access_token|credentials?)$/i;

/** Default report patterns Jenkins artifacts are matched against. */
export const DEFAULT_REPORT_PATTERNS = [
  '**/surefire-reports/*.xml',
  '**/failsafe-reports/*.xml',
  '**/test-results/**/*.xml',
  '**/junit*.xml',
  '**/test-report.json',
  '**/test-report.xml',
  '**/test-report.jsonl',
  '**/vitest*.json',
  '**/go-test*.json',
];

export function envPrefix(system: ConnectorSystem): string {
  return `SPECSHIP_${system.toUpperCase()}`;
}

/** Absolute path of a system's user-level credential file. */
export function connectorConfigPath(system: ConnectorSystem, env: NodeJS.ProcessEnv = process.env): string {
  return env[`${envPrefix(system)}_CONFIG`] ?? path.join(os.homedir(), '.specship', `${system}.json`);
}

/** Read the user-level file; null when absent; a config error when malformed. */
export function loadConnectorConfig(system: ConnectorSystem, env: NodeJS.ProcessEnv = process.env): ConnectorFileConfig | null {
  const file = connectorConfigPath(system, env);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as ConnectorFileConfig;
  } catch {
    throw new ConnectorError('config', `${CONNECTOR_DISPLAY[system]} config at ${file} is not a JSON object. Re-run "specship connect ${system}".`);
  }
}

/** Persist to the owner-only file (mode 0600), merging over what is there. */
export function saveConnectorConfig(system: ConnectorSystem, patch: ConnectorFileConfig, env: NodeJS.ProcessEnv = process.env): string {
  const file = connectorConfigPath(system, env);
  let current: ConnectorFileConfig = {};
  try {
    current = loadConnectorConfig(system, env) ?? {};
  } catch {
    current = {};
  }
  const merged: Record<string, unknown> = { ...current };
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) merged[k] = v;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeJsonFile(file, merged);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best-effort on platforms without POSIX modes */
  }
  return file;
}

/**
 * The repo-committed, non-secret settings for a system. A credential-shaped
 * key is an error naming the key, never its value (REQ-CONN-001.A2).
 */
export function loadRepoConnectorSettings(system: ConnectorSystem, cwd: string): ConnectorFileConfig {
  let cfg: any;
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(cwd, 'specship.config.json'), 'utf-8'));
  } catch {
    return {};
  }
  const block = cfg?.connectors?.[system];
  if (!block || typeof block !== 'object' || Array.isArray(block)) return {};
  for (const key of Object.keys(block)) {
    if (CREDENTIAL_KEY.test(key)) {
      throw new ConnectorError(
        'config',
        `specship.config.json holds a credential at connectors.${system}.${key}. Credentials do not belong in the repository — ` +
          `remove it and run "specship connect ${system}" to store it in ~/.specship/${system}.json.`,
      );
    }
  }
  const out: ConnectorFileConfig = {};
  for (const k of [...IDENTITY_FIELDS, 'baseUrl'] as const) {
    if (typeof block[k] === 'string' && block[k]) (out as any)[k] = block[k];
  }
  if (Array.isArray(block.reports)) out.reports = block.reports.filter((r: unknown) => typeof r === 'string');
  return out;
}

function envBool(v: string | undefined): boolean | undefined {
  if (v === undefined) return undefined;
  return v === '1' || v.toLowerCase() === 'true';
}

/** Effective settings without the "configured" check. */
export function mergeConnectorSettings(
  system: ConnectorSystem,
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): ConnectorFileConfig {
  const file = loadConnectorConfig(system, env) ?? {};
  const repo = loadRepoConnectorSettings(system, cwd);
  const p = envPrefix(system);
  const e = (k: string): string | undefined => {
    const v = env[`${p}_${k}`];
    return v === undefined || v === '' ? undefined : v;
  };
  const timeout = e('TIMEOUT_MS');
  const merged: ConnectorFileConfig = {
    baseUrl: e('BASE_URL') ?? file.baseUrl ?? repo.baseUrl,
    token: e('TOKEN') ?? file.token,
    user: e('USER') ?? file.user,
    project: repo.project ?? e('PROJECT') ?? file.project,
    repo: repo.repo ?? e('REPO') ?? file.repo,
    targetBranch: repo.targetBranch ?? e('TARGET_BRANCH') ?? file.targetBranch,
    job: repo.job ?? e('JOB') ?? file.job,
    projectKey: repo.projectKey ?? e('PROJECT_KEY') ?? file.projectKey,
    space: repo.space ?? e('SPACE') ?? file.space,
    parentPage: repo.parentPage ?? e('PARENT_PAGE') ?? file.parentPage,
    reports: e('REPORTS')?.split(',').map((s) => s.trim()).filter(Boolean) ?? repo.reports ?? file.reports,
    caCertPath: e('CA_CERT') ?? file.caCertPath,
    insecureTls: envBool(e('INSECURE_TLS')) ?? Boolean(file.insecureTls),
    timeoutMs: timeout && Number.isFinite(Number(timeout)) ? Number(timeout) : file.timeoutMs,
  };
  return merged;
}

/** Missing required fields for a system (empty when configured). */
export function missingFields(system: ConnectorSystem, s: ConnectorFileConfig): string[] {
  return REQUIRED_FIELDS[system].filter((k) => !s[k]).map(String);
}

/**
 * Resolve the effective settings, or throw a `config` error naming every
 * missing field (REQ-CONN-001.A1). Never includes a secret in the message.
 */
export function resolveConnectorSettings(
  system: ConnectorSystem,
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): ConnectorSettings {
  const s = mergeConnectorSettings(system, cwd, env);
  const missing = missingFields(system, s);
  if (missing.length > 0) {
    throw new ConnectorError(
      'config',
      `${CONNECTOR_DISPLAY[system]} is not configured: missing ${missing.join(', ')}. Run "specship connect ${system}" ` +
        `or set ${missing.map((m) => `${envPrefix(system)}_${m.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`).join(', ')}.`,
    );
  }
  return { ...s, system, baseUrl: s.baseUrl!, token: s.token!, insecureTls: Boolean(s.insecureTls) };
}

/** True when the system has every required field. Never throws. */
export function isConnectorConfigured(system: ConnectorSystem, cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    resolveConnectorSettings(system, cwd, env);
    return true;
  } catch {
    return false;
  }
}

/** Every credential file path SpecShip may hold (for the G12 read guard). */
export function credentialFilePaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = path.join(os.homedir(), '.specship');
  const files = ['jira.json', 'bitbucket.json', 'jenkins.json', 'sonarqube.json', 'confluence.json', 'telemetry.json', 'nexus.json'].map((f) => path.join(home, f));
  for (const [k, v] of Object.entries(env)) {
    if (/^SPECSHIP_[A-Z]+_CONFIG$/.test(k) && v) files.push(path.resolve(v));
  }
  return files;
}
