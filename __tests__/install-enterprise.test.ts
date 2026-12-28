/**
 * INSTENT-DOC acceptance — optional enterprise systems at install
 * (specs/lite-install-enterprise.md). Every config file is redirected into a
 * temp dir, so the real `~/.specship` is never touched.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { CANCEL } from '../src/ui/prompts';
import { ENTERPRISE_QUESTIONS, LATER_HINT, planEnterpriseSetup, runEnterpriseSetup, type EnterprisePrompter } from '../src/installer/enterprise-setup';
import type { ConnectResult } from '../src/connectors/connect';

interface Script {
  confirms: boolean[];
  answers: string[];
}

function prompter(script: Script, canPrompt = true) {
  const asked: Array<{ kind: 'confirm' | 'text' | 'password'; message: string }> = [];
  const lines: string[] = [];
  const p: EnterprisePrompter = {
    canPrompt: () => canPrompt,
    isCancel: (v: unknown): v is symbol => v === CANCEL,
    confirm: async ({ message }) => {
      asked.push({ kind: 'confirm', message });
      return script.confirms.length ? script.confirms.shift()! : CANCEL;
    },
    text: async ({ message }) => {
      asked.push({ kind: 'text', message });
      return script.answers.length ? script.answers.shift()! : CANCEL;
    },
    password: async ({ message }) => {
      asked.push({ kind: 'password', message });
      return script.answers.length ? script.answers.shift()! : CANCEL;
    },
    log: { info: (m) => lines.push(`info ${m}`), success: (m) => lines.push(`ok ${m}`), warn: (m) => lines.push(`warn ${m}`) },
  };
  return { p, asked, lines };
}

function sandbox(fn: (env: NodeJS.ProcessEnv, dir: string) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instent-'));
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      SPECSHIP_NEXUS_CONFIG: path.join(dir, 'nexus.json'),
      SPECSHIP_BITBUCKET_CONFIG: path.join(dir, 'bitbucket.json'),
      SPECSHIP_JENKINS_CONFIG: path.join(dir, 'jenkins.json'),
      SPECSHIP_SONARQUBE_CONFIG: path.join(dir, 'sonarqube.json'),
      SPECSHIP_CONFLUENCE_CONFIG: path.join(dir, 'confluence.json'),
    };
    try {
      await fn(env, dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

const ok = async (): Promise<ConnectResult> => ({ ok: true, lines: ['Bitbucket: reached PAY/payments-service'] });
const readJson = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
const written = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith('.json'));

const reqInstent001A1 = sandbox(async (env, dir) => {
  // Decline the first question.
  const a = prompter({ confirms: [false], answers: [] });
  expect(await runEnterpriseSetup(a.p, { useDefaults: false }, { env, cwd: dir, testConnector: ok })).toEqual({ saved: [] });
  expect(a.lines).toContain(`info ${LATER_HINT}`);
  // Accept, then decline every system.
  const b = prompter({ confirms: [true, false, false, false, false], answers: [] });
  expect((await runEnterpriseSetup(b.p, { useDefaults: false }, { env, cwd: dir, testConnector: ok })).saved).toEqual([]);
  expect(b.asked.map((q) => q.message)).toEqual([
    expect.stringMatching(/enterprise systems/),
    'Configure Nexus?',
    'Configure Bitbucket?',
    'Configure Jenkins?',
    'Configure SonarQube?',
  ]);
  expect(written(dir)).toEqual([]);
});

const reqInstent001A2 = sandbox(async (env, dir) => {
  fs.writeFileSync(env.SPECSHIP_SONARQUBE_CONFIG!, JSON.stringify({ baseUrl: 'https://sonar.x', token: 'tok', projectKey: 'k' }));
  expect(planEnterpriseSetup({ useDefaults: false, canPrompt: true }, dir, env)).toMatchObject({ configured: ['sonarqube'], toAsk: ['nexus', 'bitbucket', 'jenkins'] });
  const a = prompter({ confirms: [true, false, false, false], answers: [] });
  await runEnterpriseSetup(a.p, { useDefaults: false }, { env, cwd: dir, testConnector: ok });
  expect(a.lines.some((l) => /SonarQube is already configured.*specship connect sonarqube/.test(l))).toBe(true);
  expect(a.asked.map((q) => q.message)).not.toContain('Configure SonarQube?');
});

const reqInstent001A3 = sandbox(async (env, dir) => {
  for (const [useDefaults, canPrompt] of [[true, true], [false, false]] as const) {
    const a = prompter({ confirms: [true, true], answers: ['https://x'] }, canPrompt);
    await runEnterpriseSetup(a.p, { useDefaults }, { env, cwd: dir, testConnector: ok });
    expect(a.asked).toEqual([]);
    expect(a.lines.join('\n')).toMatch(/specship nexus connect.*specship connect bitbucket/);
  }
  expect(written(dir)).toEqual([]);
});

const reqInstent002A1 = sandbox(async (env, dir) => {
  const a = prompter({
    confirms: [true, false, true, true, true],
    answers: [
      'https://bitbucket.acme', 'bb-secret-token', 'PAY', 'payments-service',
      'https://jenkins.acme', 'ci-bot', 'jk-secret-token', 'payments/main',
      'https://sonar.acme', 'sq-secret-token', 'payments-service',
    ],
  });
  const r = await runEnterpriseSetup(a.p, { useDefaults: false }, { env, cwd: dir, testConnector: ok });
  expect(r.saved).toEqual(['bitbucket', 'jenkins', 'sonarqube']);
  expect(readJson(env.SPECSHIP_BITBUCKET_CONFIG!)).toEqual({ baseUrl: 'https://bitbucket.acme', token: 'bb-secret-token', project: 'PAY', repo: 'payments-service' });
  expect(readJson(env.SPECSHIP_JENKINS_CONFIG!)).toEqual({ baseUrl: 'https://jenkins.acme', user: 'ci-bot', token: 'jk-secret-token', job: 'payments/main' });
  expect(readJson(env.SPECSHIP_SONARQUBE_CONFIG!)).toEqual({ baseUrl: 'https://sonar.acme', token: 'sq-secret-token', projectKey: 'payments-service' });
  if (process.platform !== 'win32') {
    for (const f of ['bitbucket', 'jenkins', 'sonarqube']) expect(fs.statSync(env[`SPECSHIP_${f.toUpperCase()}_CONFIG`]!).mode & 0o777).toBe(0o600);
  }
});

const reqInstent002A2 = sandbox(async (env, dir) => {
  const a = prompter({ confirms: [true, true, false, false, false], answers: ['https://nexus.acme', 'svc', 'nx-secret', 'repository/npm-proxy', 'repository/maven-public', '', 'repository/go-proxy'] });
  expect((await runEnterpriseSetup(a.p, { useDefaults: false }, { env, cwd: dir, testConnector: ok })).saved).toEqual(['nexus']);
  expect(readJson(env.SPECSHIP_NEXUS_CONFIG!)).toEqual({
    baseUrl: 'https://nexus.acme',
    user: 'svc',
    token: 'nx-secret',
    repositories: { npm: 'repository/npm-proxy', maven: 'repository/maven-public', go: 'repository/go-proxy' },
  });
});

const reqInstent002A3 = sandbox(async (env, dir) => {
  const a = prompter({ confirms: [true, true, true, false, false], answers: ['', ''] });
  expect((await runEnterpriseSetup(a.p, { useDefaults: false }, { env, cwd: dir, testConnector: ok })).saved).toEqual([]);
  expect(written(dir)).toEqual([]);
  for (const sys of Object.keys(ENTERPRISE_QUESTIONS) as Array<keyof typeof ENTERPRISE_QUESTIONS>) {
    expect(ENTERPRISE_QUESTIONS[sys][0]!.field).toBe('baseUrl');
    for (const q of ENTERPRISE_QUESTIONS[sys]) if (q.field === 'token') expect(q.secret, `${sys} token`).toBe(true);
  }
  const b = prompter({ confirms: [true, false, true, false, false], answers: ['https://bb', 'tok-123456'] });
  await runEnterpriseSetup(b.p, { useDefaults: false }, { env, cwd: dir, testConnector: ok });
  expect(b.asked.find((q) => /token/i.test(q.message))?.kind).toBe('password');
});

const reqInstent003A1 = sandbox(async (env, dir) => {
  const fail = async (): Promise<ConnectResult> => ({ ok: false, lines: ['Jenkins: HTTP 401 from https://jenkins.acme'] });
  const a = prompter({ confirms: [true, false, false, true, true], answers: ['https://jenkins.acme', 'ci-bot', 'jk-secret-token', 'payments/main', 'https://sonar.acme', 'sq-secret-token', 'svc'] });
  const tested: string[] = [];
  const r = await runEnterpriseSetup(a.p, { useDefaults: false }, {
    env,
    cwd: dir,
    testConnector: async (system, c, e) => {
      tested.push(system);
      return system === 'jenkins' ? fail() : ok();
    },
  });
  expect(tested).toEqual(['jenkins', 'sonarqube']);
  expect(r.saved).toEqual(['jenkins', 'sonarqube']);
  expect(a.lines.some((l) => /^warn Jenkins saved but the connection test failed: .*401.*specship connect jenkins/.test(l))).toBe(true);
  expect(a.lines.some((l) => /^ok SonarQube connected/.test(l))).toBe(true);
});

const reqInstent003A2 = sandbox(async (env, dir) => {
  const leaky = async (): Promise<ConnectResult> => ({ ok: false, lines: ['Bitbucket: rejected token bb-very-secret-9'] });
  const a = prompter({ confirms: [true, false, true, false, false], answers: ['https://bb', 'bb-very-secret-9', 'PAY', 'svc'] });
  await runEnterpriseSetup(a.p, { useDefaults: false }, { env, cwd: dir, testConnector: leaky });
  expect(a.lines.join('\n')).not.toContain('bb-very-secret-9');
  const thrower = async (): Promise<ConnectResult> => {
    throw new Error('socket closed after bb-very-secret-9');
  };
  fs.rmSync(env.SPECSHIP_BITBUCKET_CONFIG!, { force: true });
  const c = prompter({ confirms: [true, false, true, false, false], answers: ['https://bb', 'bb-very-secret-9', 'PAY', 'svc'] });
  await runEnterpriseSetup(c.p, { useDefaults: false }, { env, cwd: dir, testConnector: thrower });
  expect(c.lines.join('\n')).not.toContain('bb-very-secret-9');
});

describe('INSTENT-DOC — optional enterprise systems at install', () => {
  it('REQ-INSTENT-001.A1: declining writes nothing and the install completes', reqInstent001A1);
  it('REQ-INSTENT-001.A2: a configured system is named and not asked about', reqInstent001A2);
  it('REQ-INSTENT-001.A3: non-interactive installs ask nothing and name the later commands', reqInstent001A3);
  it('REQ-INSTENT-002.A1: connector answers land in the files specship connect writes, mode 0600', reqInstent002A1);
  it('REQ-INSTENT-002.A2: Nexus answers land in nexus.json; a blank ecosystem is absent', reqInstent002A2);
  it('REQ-INSTENT-002.A3: a blank base URL saves nothing; tokens are masked prompts', reqInstent002A3);
  it('REQ-INSTENT-003.A1: a failed test is a warning with the fix command, and setup continues', reqInstent003A1);
  it('REQ-INSTENT-003.A2: no printed line contains the entered token', reqInstent003A2);
});
