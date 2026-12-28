/**
 * Optional enterprise systems at install (INSTENT-DOC): Nexus, Bitbucket,
 * Jenkins and SonarQube. Every question is optional; answers are saved by the
 * same functions `specship nexus connect` / `specship connect` use, and a
 * failed connection test never fails the install.
 */

import { isConnectorConfigured, saveConnectorConfig, type ConnectorFileConfig } from '../connectors/config';
import { runConnect, type ConnectResult } from '../connectors/connect';
import type { ConnectorSystem } from '../connectors/types';
import { NEXUS_ECOSYSTEMS, resolveNexusSettings, saveNexusConfig, type NexusEcosystem, type NexusFileConfig } from '../nexus/config';

export type EnterpriseSystem = 'nexus' | 'bitbucket' | 'jenkins' | 'sonarqube';
export const ENTERPRISE_SYSTEMS: readonly EnterpriseSystem[] = ['nexus', 'bitbucket', 'jenkins', 'sonarqube'];

export interface EnterpriseQuestion {
  /** Field the answer is saved under; `repositories.<eco>` for Nexus repositories. */
  field: string;
  message: string;
  placeholder?: string;
  secret?: boolean;
  /** An optional field may be left blank; a required one ends the system's setup when blank. */
  optional?: boolean;
}

const DISPLAY: Record<EnterpriseSystem, string> = { nexus: 'Nexus', bitbucket: 'Bitbucket', jenkins: 'Jenkins', sonarqube: 'SonarQube' };

/** The prompts per system, in order (REQ-INSTENT-002). `baseUrl` is always first. */
export const ENTERPRISE_QUESTIONS: Record<EnterpriseSystem, EnterpriseQuestion[]> = {
  nexus: [
    { field: 'baseUrl', message: 'Nexus base URL (blank to skip)', placeholder: 'https://nexus.example.com' },
    { field: 'user', message: 'Nexus user (blank for none)', optional: true },
    { field: 'token', message: 'Nexus token or password (blank for none)', secret: true, optional: true },
    ...NEXUS_ECOSYSTEMS.map((eco) => ({
      field: `repositories.${eco}`,
      message: `Nexus ${eco} repository (blank if none)`,
      placeholder: `repository/${eco}-proxy`,
      optional: true,
    })),
  ],
  bitbucket: [
    { field: 'baseUrl', message: 'Bitbucket base URL (blank to skip)', placeholder: 'https://bitbucket.example.com' },
    { field: 'token', message: 'Bitbucket HTTP access token', secret: true },
    { field: 'project', message: 'Bitbucket project key', placeholder: 'PAY' },
    { field: 'repo', message: 'Bitbucket repository slug', placeholder: 'payments-service' },
  ],
  jenkins: [
    { field: 'baseUrl', message: 'Jenkins base URL (blank to skip)', placeholder: 'https://jenkins.example.com' },
    { field: 'user', message: 'Jenkins user' },
    { field: 'token', message: 'Jenkins API token', secret: true },
    { field: 'job', message: 'Jenkins job path', placeholder: 'payments/main' },
  ],
  sonarqube: [
    { field: 'baseUrl', message: 'SonarQube base URL (blank to skip)', placeholder: 'https://sonar.example.com' },
    { field: 'token', message: 'SonarQube token', secret: true },
    { field: 'projectKey', message: 'SonarQube project key', placeholder: 'payments-service' },
  ],
};

/** The minimal prompt surface (the installer passes `src/ui/prompts`). */
export interface EnterprisePrompter {
  confirm(opts: { message: string; initialValue?: boolean }): Promise<boolean | symbol>;
  text(opts: { message: string; placeholder?: string }): Promise<string | symbol>;
  password(opts: { message: string }): Promise<string | symbol>;
  isCancel(v: unknown): v is symbol;
  canPrompt(): boolean;
  log: { info(m: string): void; success(m: string): void; warn(m: string): void };
}

export interface EnterpriseSetupDeps {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** One read-only call per connector, as `specship connect <system> --test-only` (REQ-INSTENT-003). */
  testConnector?: (system: ConnectorSystem, cwd: string, env: NodeJS.ProcessEnv) => Promise<ConnectResult>;
}

export const LATER_HINT =
  'Enterprise systems are optional. Set them up any time with `specship nexus connect` and `specship connect bitbucket|jenkins|sonarqube`.';

function isConfigured(system: EnterpriseSystem, cwd: string, env: NodeJS.ProcessEnv): boolean {
  try {
    if (system === 'nexus') return !!resolveNexusSettings(env).baseUrl;
    return isConnectorConfigured(system, cwd, env);
  } catch {
    return false;
  }
}

function changeCommand(system: EnterpriseSystem): string {
  return system === 'nexus' ? 'specship nexus connect' : `specship connect ${system}`;
}

export interface EnterprisePlan {
  ask: boolean;
  configured: EnterpriseSystem[];
  toAsk: EnterpriseSystem[];
}

/** What to ask (REQ-INSTENT-001): nothing non-interactively; never a system already configured. */
export function planEnterpriseSetup(input: { useDefaults: boolean; canPrompt: boolean }, cwd: string, env: NodeJS.ProcessEnv): EnterprisePlan {
  const configured = ENTERPRISE_SYSTEMS.filter((s) => isConfigured(s, cwd, env));
  const toAsk = ENTERPRISE_SYSTEMS.filter((s) => !configured.includes(s));
  return { ask: !input.useDefaults && input.canPrompt && toAsk.length > 0, configured, toAsk };
}

/** Save one system's answers through the existing save functions (REQ-INSTENT-002). Returns the file path. */
export function saveEnterpriseAnswers(system: EnterpriseSystem, answers: Record<string, string>, env: NodeJS.ProcessEnv): string {
  if (system === 'nexus') {
    const repositories: Partial<Record<NexusEcosystem, string>> = {};
    for (const eco of NEXUS_ECOSYSTEMS) if (answers[`repositories.${eco}`]) repositories[eco] = answers[`repositories.${eco}`];
    const patch: NexusFileConfig = {
      baseUrl: answers.baseUrl,
      user: answers.user || undefined,
      token: answers.token || undefined,
      ...(Object.keys(repositories).length ? { repositories } : {}),
    };
    return saveNexusConfig(patch, env);
  }
  const patch: ConnectorFileConfig = {};
  for (const [k, v] of Object.entries(answers)) if (v) (patch as Record<string, string>)[k] = v;
  return saveConnectorConfig(system, patch, env);
}

/** Strip every secret the user typed from a line we are about to print. */
function redact(line: string, secrets: string[]): string {
  let out = line;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('***');
  return out;
}

/**
 * Ask, save and test (REQ-INSTENT-001..003). Never throws and never fails the
 * install: a cancelled prompt ends the setup, a failed test is a warning.
 */
export async function runEnterpriseSetup(
  p: EnterprisePrompter,
  input: { useDefaults: boolean },
  deps: EnterpriseSetupDeps = {},
): Promise<{ saved: EnterpriseSystem[] }> {
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  const test = deps.testConnector ?? ((system, c, e) => runConnect(system, { testOnly: true, cwd: c, env: e }));
  const saved: EnterpriseSystem[] = [];
  try {
    const plan = planEnterpriseSetup({ useDefaults: input.useDefaults, canPrompt: p.canPrompt() }, cwd, env);
    for (const s of plan.configured) p.log.info(`${DISPLAY[s]} is already configured (change it with \`${changeCommand(s)}\`).`);
    if (!plan.ask) {
      if (plan.toAsk.length > 0) p.log.info(LATER_HINT);
      return { saved };
    }
    const go = await p.confirm({ message: 'Set up enterprise systems now (Nexus, Bitbucket, Jenkins, SonarQube)? All optional', initialValue: false });
    if (p.isCancel(go) || go !== true) {
      p.log.info(LATER_HINT);
      return { saved };
    }
    for (const system of plan.toAsk) {
      const want = await p.confirm({ message: `Configure ${DISPLAY[system]}?`, initialValue: false });
      if (p.isCancel(want)) return { saved };
      if (want !== true) continue;
      const answers: Record<string, string> = {};
      let complete = true;
      for (const q of ENTERPRISE_QUESTIONS[system]) {
        const v = q.secret ? await p.password({ message: q.message }) : await p.text({ message: q.message, placeholder: q.placeholder });
        if (p.isCancel(v)) return { saved };
        const value = String(v).trim();
        if (!value && !q.optional) {
          if (q.field !== 'baseUrl') p.log.warn(`${DISPLAY[system]} skipped: ${q.message.toLowerCase()} is required. Run \`${changeCommand(system)}\` later.`);
          complete = false;
          break;
        }
        if (value) answers[q.field] = value;
      }
      if (!complete) continue;
      const secrets = ENTERPRISE_QUESTIONS[system].filter((q) => q.secret).map((q) => answers[q.field] ?? '');
      const file = saveEnterpriseAnswers(system, answers, env);
      saved.push(system);
      p.log.success(`${DISPLAY[system]} saved to ${file}.`);
      if (system === 'nexus') {
        p.log.info('Check it with `specship nexus audit`.');
        continue;
      }
      try {
        const r = await test(system, cwd, env);
        const detail = redact(r.lines.filter(Boolean).slice(-1)[0] ?? '', secrets);
        if (r.ok) p.log.success(`${DISPLAY[system]} connected${detail ? `: ${detail}` : '.'}`);
        else p.log.warn(`${DISPLAY[system]} saved but the connection test failed${detail ? `: ${detail}` : ''}. Fix it with \`${changeCommand(system)}\`.`);
      } catch (err) {
        const why = redact(err instanceof Error ? err.message : String(err), secrets);
        p.log.warn(`${DISPLAY[system]} saved but the connection test failed: ${why}. Fix it with \`${changeCommand(system)}\`.`);
      }
    }
  } catch (err) {
    p.log.warn(`Enterprise setup stopped: ${err instanceof Error ? err.message : String(err)}. ${LATER_HINT}`);
  }
  return { saved };
}
