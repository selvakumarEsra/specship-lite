/**
 * CONN-DOC REQ-CONN-005 — `specship connect <system>` configures and tests a
 * connector against local stubs.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runConnect } from '../../src/connectors/connect';
import { isolateConnectorEnv, startBitbucketStub } from './fixtures/connector-stub-server';

const TOKEN = 'bb-connect-token-555666';
let iso: ReturnType<typeof isolateConnectorEnv>;
let bb: Awaited<ReturnType<typeof startBitbucketStub>>;
let cwd: string;

beforeEach(async () => {
  iso = isolateConnectorEnv();
  bb = await startBitbucketStub('PAY', 'billing');
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-cwd-'));
});
afterEach(async () => {
  await bb.close();
  iso.restore();
  fs.rmSync(cwd, { recursive: true, force: true });
});

async function reqConn005A1(): Promise<void> {
  const r = await runConnect('bitbucket', { baseUrl: bb.url, token: TOKEN, project: 'PAY', repo: 'billing', cwd });
  expect(r.ok, r.lines.join('\n')).toBe(true);
  const file = iso.env.SPECSHIP_BITBUCKET_CONFIG;
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toMatchObject({ baseUrl: bb.url, token: TOKEN, project: 'PAY', repo: 'billing' });
  expect(r.lines.join('\n')).toMatch(/Connected to Bitbucket Data Center .*repository/);
  expect(r.lines.join('\n')).not.toContain(TOKEN);
  expect(bb.requestsFor('GET', '/rest/api/1.0/projects/PAY/repos/billing').length).toBe(1);
}

async function reqConn005A2(): Promise<void> {
  bb.setRoute('GET /rest/api/1.0/projects/PAY/repos/billing', { status: 401, body: { errors: [{ message: 'Authentication failed' }] } });
  const r = await runConnect('bitbucket', { baseUrl: bb.url, token: TOKEN, project: 'PAY', repo: 'billing', cwd });
  expect(r.ok).toBe(false);
  const text = r.lines.join('\n');
  expect(text).toMatch(/test failed — auth:/);
  expect(text).toMatch(/--test-only/);
  expect(text).not.toContain(TOKEN);
  expect(fs.existsSync(iso.env.SPECSHIP_BITBUCKET_CONFIG)).toBe(true);
  // Fix the server side and re-test without rewriting anything.
  bb.setRoute('GET /rest/api/1.0/projects/PAY/repos/billing', { body: { slug: 'billing', project: { key: 'PAY' } } });
  const again = await runConnect('bitbucket', { testOnly: true, cwd });
  expect(again.ok, again.lines.join('\n')).toBe(true);
}

async function reqConn005A3(): Promise<void> {
  const unknown = await runConnect('gitlab', { cwd });
  expect(unknown.ok).toBe(false);
  expect(unknown.lines.join('\n')).toMatch(/bitbucket, jenkins, sonarqube, confluence, jira/);
  const empty = await runConnect('jenkins', { testOnly: true, cwd });
  expect(empty.ok).toBe(false);
  expect(empty.lines.join('\n')).toMatch(/not configured: missing baseUrl, user, token, job|not configured: missing/);
  expect(fs.existsSync(iso.env.SPECSHIP_JENKINS_CONFIG)).toBe(false);
}

describe('REQ-CONN-005 — specship connect', () => {
  it('REQ-CONN-005.A1: writes an owner-only file, probes the repository, never prints the token', reqConn005A1);
  it('REQ-CONN-005.A2: a failed probe names the failure, keeps the fields, and --test-only re-tests', reqConn005A2);
  it('REQ-CONN-005.A3: an unknown system names the known ones; --test-only with nothing configured says so', reqConn005A3);
});
