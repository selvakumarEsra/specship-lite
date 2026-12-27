/**
 * `specship connect <system>` (CONN-DOC, REQ-CONN-005): one command that
 * configures and tests each connector. Writes the given fields to the
 * system's owner-only file, then makes one read-only call. `--test-only`
 * tests what is already configured. Output never carries a token.
 */

import { BitbucketClient } from './bitbucket';
import { JenkinsClient } from './jenkins';
import { SonarQubeClient } from './sonarqube';
import { ConfluenceClient } from './confluence';
import { connectorConfigPath, mergeConnectorSettings, missingFields, saveConnectorConfig, type ConnectorFileConfig } from './config';
import { ConnectorError, CONNECTOR_DISPLAY, CONNECTOR_SYSTEMS, type ConnectorSystem } from './types';

export const CONNECT_SYSTEMS = [...CONNECTOR_SYSTEMS, 'jira'] as const;
export type ConnectSystem = (typeof CONNECT_SYSTEMS)[number];

export interface ConnectOptions {
  baseUrl?: string;
  token?: string;
  user?: string;
  project?: string;
  repo?: string;
  targetBranch?: string;
  job?: string;
  projectKey?: string;
  space?: string;
  parentPage?: string;
  caCert?: string;
  insecureTls?: boolean;
  testOnly?: boolean;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface ConnectResult {
  ok: boolean;
  lines: string[];
}

function isSystem(s: string): s is ConnectSystem {
  return (CONNECT_SYSTEMS as readonly string[]).includes(s);
}

export async function runConnect(system: string, opts: ConnectOptions = {}): Promise<ConnectResult> {
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  if (!isSystem(system)) {
    return { ok: false, lines: [`Unknown system "${system}". Known systems: ${CONNECT_SYSTEMS.join(', ')}.`] };
  }
  if (system === 'jira') return connectJira(opts, cwd);

  const lines: string[] = [];
  const display = CONNECTOR_DISPLAY[system];
  if (!opts.testOnly) {
    const patch: ConnectorFileConfig = {
      baseUrl: opts.baseUrl,
      token: opts.token,
      user: opts.user,
      project: opts.project,
      repo: opts.repo,
      targetBranch: opts.targetBranch,
      job: opts.job,
      projectKey: opts.projectKey,
      space: opts.space,
      parentPage: opts.parentPage,
      caCertPath: opts.caCert,
      insecureTls: opts.insecureTls ? true : undefined,
    };
    const file = saveConnectorConfig(system, patch, env);
    lines.push(`Saved ${display} settings to ${file} (owner-only).`);
  }

  let merged: ConnectorFileConfig;
  try {
    merged = mergeConnectorSettings(system, cwd, env);
  } catch (err) {
    return { ok: false, lines: [...lines, describe(err)] };
  }
  const missing = missingFields(system, merged);
  if (missing.length > 0) {
    lines.push(`${display} is not configured: missing ${missing.join(', ')} (${connectorConfigPath(system, env)}).`);
    return { ok: false, lines };
  }
  try {
    const reached = await probe(system, cwd, env);
    lines.push(`Connected to ${display} at ${new URL(merged.baseUrl!).host}: ${reached}.`);
    return { ok: true, lines };
  } catch (err) {
    lines.push(`${display} test failed — ${describe(err)}`);
    if (!opts.testOnly) lines.push(`The settings were saved; fix the field and re-run "specship connect ${system} --test-only".`);
    return { ok: false, lines };
  }
}

async function probe(system: ConnectorSystem, cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  switch (system) {
    case 'bitbucket': {
      const r = await BitbucketClient.fromConfig(cwd, env).testConnection();
      return `repository ${r.repository}`;
    }
    case 'jenkins': {
      const r = await JenkinsClient.fromConfig(cwd, env).testConnection();
      return `job ${r.job}`;
    }
    case 'sonarqube': {
      const r = await SonarQubeClient.fromConfig(cwd, env).testConnection();
      return `project ${r.project}`;
    }
    case 'confluence': {
      const r = await ConfluenceClient.fromConfig(cwd, env).testConnection();
      return `space ${r.space} (${r.name})`;
    }
  }
}

function describe(err: unknown): string {
  if (err instanceof ConnectorError) return `${err.kind}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

/** Jira keeps its own file and client; `connect jira` writes a Data Center PAT and probes /myself. */
async function connectJira(opts: ConnectOptions, cwd: string): Promise<ConnectResult> {
  const { loadJiraConfig, saveJiraConfig, resolveJiraCredentials, jiraConfigPath } = await import('../jira/config');
  const { JiraClient } = await import('../jira/client');
  const lines: string[] = [];
  if (!opts.testOnly) {
    const current = (loadJiraConfig() ?? {}) as Record<string, unknown>;
    const next: Record<string, unknown> = { ...current };
    if (opts.baseUrl) next.baseUrl = opts.baseUrl;
    if (opts.token) {
      next.pat = opts.token;
      next.deployment = 'datacenter';
    }
    if (opts.project) next.project = opts.project;
    if (opts.caCert) next.caCertPath = opts.caCert;
    if (opts.insecureTls) next.insecureTls = true;
    saveJiraConfig(next as any);
    lines.push(`Saved Jira settings to ${jiraConfigPath()} (owner-only).`);
  }
  try {
    const creds = resolveJiraCredentials(cwd);
    const me = await new JiraClient(creds).testConnection();
    lines.push(`Connected to Jira at ${new URL(creds.baseUrl).host} as ${me.displayName ?? me.accountId ?? 'the token user'}.`);
    return { ok: true, lines };
  } catch (err) {
    lines.push(`Jira test failed — ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, lines };
  }
}
