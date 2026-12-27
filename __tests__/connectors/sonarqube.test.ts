/**
 * CONN-DOC REQ-CONN-004 — the SonarQube scanner lane against a local stub.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SonarQubeClient, sonarLane } from '../../src/connectors/sonarqube';
import { startSonarStub } from './fixtures/connector-stub-server';

const TOKEN = 'squ_token_0123456789';
let sq: Awaited<ReturnType<typeof startSonarStub>>;
let client: SonarQubeClient;

beforeEach(async () => {
  sq = await startSonarStub('pay-billing');
  client = new SonarQubeClient({ baseUrl: sq.url, token: TOKEN, projectKey: 'pay-billing' });
});
afterEach(async () => {
  await sq.close();
});

async function reqConn004A1(): Promise<void> {
  sq.state.gate = 'OK';
  expect((await sonarLane(client, 'feature/x')).status).toBe('passed');
  const [gateReq] = sq.requestsFor('GET', '/api/qualitygates/project_status');
  expect(gateReq.url).toContain('branch=feature%2Fx');
  sq.state.gate = 'ERROR';
  sq.state.conditions = [
    { metricKey: 'new_coverage', status: 'ERROR', actualValue: '61.2', errorThreshold: '80', comparator: 'LT' },
    { metricKey: 'new_bugs', status: 'OK', actualValue: '0', errorThreshold: '0', comparator: 'GT' },
  ];
  const failed = await sonarLane(client, 'feature/x');
  expect(failed.status).toBe('failed');
  expect(failed.reason).toContain('new_coverage 61.2 (threshold < 80)');
  expect(failed.reason).not.toContain('new_bugs');
}

async function reqConn004A2(): Promise<void> {
  sq.state.severities = { BLOCKER: 1, CRITICAL: 0, MAJOR: 3, MINOR: 7 };
  const lane = await sonarLane(client, 'feature/x');
  expect((lane.details as { newIssues: Record<string, number> }).newIssues).toEqual({ BLOCKER: 1, CRITICAL: 0, MAJOR: 3, MINOR: 7, INFO: 0 });
  const [issuesReq] = sq.requestsFor('GET', '/api/issues/search');
  expect(issuesReq.url).toContain('facets=severities');
  expect(issuesReq.url).toContain('componentKeys=pay-billing');
}

async function reqConn004A3(): Promise<void> {
  sq.state.gate = 'NONE';
  const none = await sonarLane(client);
  expect(none.status).toBe('skipped');
  expect(none.reason).toMatch(/no quality gate result/);
  const unknown = await sonarLane(new SonarQubeClient({ baseUrl: sq.url, token: TOKEN, projectKey: 'nope' }));
  expect(unknown.status).toBe('skipped');
  expect(unknown.reason).toMatch(/not-found/);
  const port = sq.port;
  await sq.close();
  const down = await sonarLane(new SonarQubeClient({ baseUrl: `http://127.0.0.1:${port}`, token: TOKEN, projectKey: 'pay-billing' }));
  expect(down.status).toBe('skipped');
  expect(down.reason).toMatch(/network/);
  expect(JSON.stringify([none, unknown, down])).not.toContain(TOKEN);
  sq = await startSonarStub('pay-billing'); // for afterEach
}

describe('REQ-CONN-004 — SonarQube scanner lane', () => {
  it('REQ-CONN-004.A1: OK passes; ERROR fails naming each failing condition', reqConn004A1);
  it('REQ-CONN-004.A2: new issues are counted by severity', reqConn004A2);
  it('REQ-CONN-004.A3: NONE, an unknown project or an unreachable server is skipped', reqConn004A3);
});
