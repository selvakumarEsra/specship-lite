/**
 * CONN-DOC REQ-CONN-001 — one guarded transport and one credential pattern for
 * every connector, driven over a real loopback socket (never a real system).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConnectorHttp, resolveRequestUrl } from '../../src/connectors/http';
import {
  connectorConfigPath,
  resolveConnectorSettings,
  saveConnectorConfig,
} from '../../src/connectors/config';
import { BitbucketClient } from '../../src/connectors/bitbucket';
import { JenkinsClient } from '../../src/connectors/jenkins';
import { SonarQubeClient } from '../../src/connectors/sonarqube';
import { ConnectorError, skippedLane } from '../../src/connectors/types';
import { isolateConnectorEnv, startStub, STUB_TLS_CERT, type Stub } from './fixtures/connector-stub-server';

const TOKEN = 'tok-SECRET-1234567890';
let iso: ReturnType<typeof isolateConnectorEnv>;
let stubs: Stub[] = [];
let project: string;

beforeEach(() => {
  iso = isolateConnectorEnv();
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-proj-'));
});
afterEach(async () => {
  for (const s of stubs) await s.close();
  stubs = [];
  iso.restore();
  fs.rmSync(project, { recursive: true, force: true });
});

async function stub(opts: { tls?: boolean } = {}): Promise<Stub> {
  const s = await startStub(opts);
  stubs.push(s);
  return s;
}

function http(baseUrl: string, extra: Partial<ConstructorParameters<typeof ConnectorHttp>[0]> = {}): ConnectorHttp {
  return new ConnectorHttp({ system: 'Bitbucket Data Center', baseUrl, authHeader: `Bearer ${TOKEN}`, secrets: [TOKEN], ...extra });
}

async function errorOf(p: Promise<unknown>): Promise<ConnectorError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(ConnectorError);
    return err as ConnectorError;
  }
  throw new Error('expected a ConnectorError');
}

function reqConn001A1(): void {
  const file = saveConnectorConfig('bitbucket', { baseUrl: 'https://bb.example', token: TOKEN, project: 'PAY', repo: 'billing' });
  expect(file).toBe(connectorConfigPath('bitbucket'));
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  // Env overrides the file field by field.
  process.env.SPECSHIP_BITBUCKET_BASE_URL = 'https://bb2.example';
  const s = resolveConnectorSettings('bitbucket', project);
  expect(s.baseUrl).toBe('https://bb2.example');
  expect(s.token).toBe(TOKEN);
  delete process.env.SPECSHIP_BITBUCKET_BASE_URL;
  // Nothing configured → names every missing field.
  expect(() => resolveConnectorSettings('sonarqube', project)).toThrow(/not configured: missing baseUrl, token, projectKey/);
}

function reqConn001A2(): void {
  saveConnectorConfig('jenkins', { baseUrl: 'https://ci.example', user: 'svc', token: TOKEN, job: 'from-file' });
  fs.writeFileSync(path.join(project, 'specship.config.json'), JSON.stringify({ connectors: { jenkins: { job: 'payments/billing' } } }));
  process.env.SPECSHIP_JENKINS_JOB = 'from-env';
  expect(resolveConnectorSettings('jenkins', project).job).toBe('payments/billing');
  delete process.env.SPECSHIP_JENKINS_JOB;
  fs.writeFileSync(path.join(project, 'specship.config.json'), JSON.stringify({ connectors: { jenkins: { job: 'x', apiToken: 'LEAKED-VALUE-999' } } }));
  let msg = '';
  try {
    resolveConnectorSettings('jenkins', project);
  } catch (err) {
    msg = (err as Error).message;
    expect((err as ConnectorError).kind).toBe('config');
  }
  expect(msg).toMatch(/connectors\.jenkins\.apiToken/);
  expect(msg).not.toContain('LEAKED-VALUE-999');
}

async function reqConn001A3(): Promise<void> {
  const s = await stub();
  s.setRoute('GET /moved', { status: 302, headers: { Location: 'http://evil.example/steal' } });
  const c = http(s.url);
  const redirected = await errorOf(c.request('GET', '/moved'));
  expect(redirected.kind).toBe('redirect');
  // The redirect was not followed: one request only, to the stub.
  expect(s.requests.map((r) => r.pathname)).toEqual(['/moved']);
  // An absolute URL on another host is refused before anything is sent.
  const before = s.requests.length;
  const refused = await errorOf(c.request('GET', 'http://evil.example/queue/item/1/api/json'));
  expect(refused.kind).toBe('redirect');
  expect(s.requests.length).toBe(before);
  expect(resolveRequestUrl('https://a.example/ctx', '//evil.example/x')).toEqual({ refused: false, url: 'https://a.example/ctx//evil.example/x' });
  expect(resolveRequestUrl('https://a.example', 'https://a.example@evil.example/').refused).toBe(true);
}

async function reqConn001A4(): Promise<void> {
  const s = await stub();
  s.setRoute('GET /401', { status: 401, body: { errors: [{ message: `bad token ${TOKEN}` }] } });
  s.setRoute('GET /403', { status: 403 });
  s.setRoute('GET /500', { status: 500, body: { errors: [{ message: `boom ${TOKEN}` }] } });
  s.setRoute('GET /slow', { delayMs: 400, body: {} });
  const c = http(s.url, { timeoutMs: 100 });
  const kinds: Array<[string, string]> = [];
  for (const p of ['/401', '/403', '/nope', '/slow', '/500']) {
    const e = await errorOf(c.request('GET', p));
    kinds.push([p, e.kind]);
    expect(e.message).not.toContain(TOKEN);
    const lane = skippedLane('bitbucket', e);
    expect(lane.status).toBe('skipped');
    expect(lane.reason).toContain(e.kind);
    expect(lane.reason).not.toContain(TOKEN);
  }
  expect(kinds).toEqual([['/401', 'auth'], ['/403', 'permission'], ['/nope', 'not-found'], ['/slow', 'timeout'], ['/500', 'http']]);
  // A refused connection is `network`.
  const port = s.port;
  await s.close();
  stubs = stubs.filter((x) => x !== s);
  const down = await errorOf(http(`http://127.0.0.1:${port}`).request('GET', '/x'));
  expect(down.kind).toBe('network');
  expect(down.message).not.toContain(TOKEN);
}

async function reqConn001A5(): Promise<void> {
  const s = await stub({ tls: true });
  s.setRoute('GET /ok', { body: { ok: true } });
  const base = `https://localhost:${s.port}`;
  const viaCa = await http(base, { caCertPath: STUB_TLS_CERT }).getJson<{ ok: boolean }>('/ok');
  expect(viaCa.ok).toBe(true);
  // Without the CA the same server is refused as a network (certificate) failure.
  const untrusted = await errorOf(http(base).request('GET', '/ok'));
  expect(untrusted.kind).toBe('network');
  expect(untrusted.message).toMatch(/CA_CERT|certificate/i);
  const missing = path.join(project, 'no-such-ca.pem');
  expect(() => http(base, { caCertPath: missing })).toThrow(missing);
}

async function reqConn001A6(): Promise<void> {
  const s = await stub();
  s.setRoute('GET /rest/api/1.0/projects/PAY/repos/billing', { body: { slug: 'billing', project: { key: 'PAY' } } });
  s.setRoute('GET /job/payments/job/billing/api/json', { body: { fullName: 'payments/billing' } });
  s.setRoute('GET /api/authentication/validate', { body: { valid: true } });
  s.setRoute('GET /api/components/show', { body: { component: { key: 'pay' } } });
  await new BitbucketClient({ baseUrl: s.url, token: TOKEN, project: 'PAY', repo: 'billing' }).testConnection();
  await new JenkinsClient({ baseUrl: s.url, token: TOKEN, user: 'svc', job: 'payments/billing' }).testConnection();
  await new SonarQubeClient({ baseUrl: s.url, token: TOKEN, projectKey: 'pay' }).testConnection();
  const auth = s.requests.map((r) => r.headers.authorization);
  expect(auth[0]).toBe(`Bearer ${TOKEN}`);
  expect(auth[1]).toBe(`Basic ${Buffer.from(`svc:${TOKEN}`).toString('base64')}`);
  expect(auth[2]).toBe(`Bearer ${TOKEN}`);
  expect(s.requests.every((r) => r.headers.host === `127.0.0.1:${s.port}`)).toBe(true);
}

describe('REQ-CONN-001 — shared transport and credentials', () => {
  it('REQ-CONN-001.A1: owner-only file, env overrides per field, missing fields named', reqConn001A1);
  it('REQ-CONN-001.A2: a credential in specship.config.json is rejected; identity fields win', reqConn001A2);
  it('REQ-CONN-001.A3: redirects and off-host URLs are refused, never followed', reqConn001A3);
  it('REQ-CONN-001.A4: failure kinds, token-free messages, skipped lanes', reqConn001A4);
  it('REQ-CONN-001.A5: a custom CA bundle reaches a TLS server signed by it', reqConn001A5);
  it('REQ-CONN-001.A6: Bearer for Bitbucket and SonarQube, Basic for Jenkins, only to the configured host', reqConn001A6);
});
