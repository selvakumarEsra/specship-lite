/**
 * CONN-DOC REQ-CONN-003 — the Jenkins connector against a local stub (never a
 * real system): trigger, queue, poll, report download and ingest.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import SpecShip from '../../src';
import { JenkinsClient, jenkinsJobPath, runJenkinsVerification } from '../../src/connectors/jenkins';
import { checkRelease } from '../../src/pulse/pulse';
import { BIN } from '../helpers/telemetry-fixtures';
import { isolateConnectorEnv, startJenkinsStub } from './fixtures/connector-stub-server';

const TOKEN = 'jenkins-api-token-XYZ123';
const noSleep = async (): Promise<void> => undefined;
let jk: Awaited<ReturnType<typeof startJenkinsStub>>;
let client: JenkinsClient;
let dest: string;
let iso: ReturnType<typeof isolateConnectorEnv>;

beforeEach(async () => {
  iso = isolateConnectorEnv();
  jk = await startJenkinsStub('/job/payments/job/billing');
  client = new JenkinsClient({ baseUrl: jk.url, token: TOKEN, user: 'svc', job: 'payments/billing' });
  dest = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-dest-'));
});
afterEach(async () => {
  await jk.close();
  iso.restore();
  fs.rmSync(dest, { recursive: true, force: true });
});

const VITEST_REPORT = JSON.stringify({
  testResults: [
    { name: '__tests__/fee.test.ts', status: 'passed', assertionResults: [{ title: 'chargesFee', fullName: 'chargesFee', status: 'passed', failureMessages: [] }] },
  ],
});

async function reqConn003A1(): Promise<void> {
  expect(jenkinsJobPath('payments/billing')).toBe('/job/payments/job/billing');
  jk.state.queuePolls = 2;
  jk.state.buildingPolls = 2;
  const queue = await client.triggerBuild({ SPEC: 'REQ-DEMO-001', BRANCH: 'feature/x' });
  expect(queue).toMatch(/\/queue\/item\/42\/$/);
  expect(jk.state.triggers).toEqual([{ SPEC: 'REQ-DEMO-001', BRANCH: 'feature/x' }]);
  const build = await client.waitForBuild(queue, { pollMs: 0, sleep: noSleep });
  expect(build.number).toBe(42);
  expect(build.building).toBe(false);
  expect(build.result).toBe('SUCCESS');
  expect(jk.requestsFor('GET', '/queue/item/*/api/json').length).toBe(3);
  expect(jk.requestsFor('GET', '/job/payments/job/billing/42/api/json').length).toBe(3);
}

async function reqConn003A2(): Promise<void> {
  jk.state.artifacts = { 'reports/vitest.json': VITEST_REPORT, 'build/app.jar': 'binary' };
  const ingested: string[] = [];
  const lane = await runJenkinsVerification({ client, destDir: dest, reportPatterns: ['reports/*.json'], pollMs: 0, sleep: noSleep, ingest: (f) => void ingested.push(f) });
  expect(lane.status).toBe('passed');
  expect(fs.readFileSync(path.join(dest, 'reports', 'vitest.json'), 'utf-8')).toBe(VITEST_REPORT);
  expect(fs.existsSync(path.join(dest, 'build', 'app.jar'))).toBe(false);
  expect(ingested).toEqual([path.join(dest, 'reports', 'vitest.json')]);
  jk.state.artifacts = { 'build/app.jar': 'binary' };
  const none = await runJenkinsVerification({ client, destDir: dest, reportPatterns: ['reports/*.json'], pollMs: 0, sleep: noSleep });
  expect(none.status).toBe('skipped');
  expect(none.reason).toMatch(/no test reports archived/);
}

async function reqConn003A3(): Promise<void> {
  jk.state.artifacts = { 'reports/vitest.json': VITEST_REPORT };
  const run = async (): Promise<Awaited<ReturnType<typeof runJenkinsVerification>> & { ingested: number }> => {
    let ingested = 0;
    const lane = await runJenkinsVerification({ client, destDir: dest, reportPatterns: ['reports/*.json'], pollMs: 0, sleep: noSleep, ingest: () => void ingested++ });
    return { ...lane, ingested };
  };
  jk.state.result = 'SUCCESS';
  expect((await run()).status).toBe('passed');
  for (const r of ['FAILURE', 'UNSTABLE'] as const) {
    jk.state.result = r;
    const lane = await run();
    expect(lane.status).toBe('failed');
    expect(lane.reason).toContain(r);
    expect(lane.ingested).toBe(1);
  }
  jk.state.result = 'ABORTED';
  const aborted = await run();
  expect(aborted.status).toBe('skipped');
  expect(aborted.reason).toMatch(/ABORTED/);
  jk.state.cancelQueue = true;
  const cancelled = await run();
  expect(cancelled.status).toBe('skipped');
  expect(cancelled.reason).toMatch(/cancelled/);
  jk.state.cancelQueue = false;
  jk.state.buildingPolls = 1000;
  const slow = await runJenkinsVerification({ client, destDir: dest, pollMs: 0, timeoutMs: 30, sleep: () => new Promise((r) => setTimeout(r, 5)) });
  expect(slow.status).toBe('skipped');
  expect(slow.reason).toMatch(/timeout/);
  expect(JSON.stringify([aborted, cancelled, slow])).not.toContain(TOKEN);
}

function runCli(args: string[], env: Record<string, string>): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], { env: { ...process.env, ...env }, timeout: 60_000 }, (err, stdout, stderr) => {
      resolve({ status: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

const SPEC = `---
id: JK-DOC
title: Jenkins ingest fixture
---

<!-- id: JK-DOC -->
# Jenkins ingest fixture

<!-- id: REQ-JK-001 -->
## The fee MUST be one more than the amount

properties: none — a fixture

implementations:
  - src/fee.ts:fee

verifies:
  - __tests__/fee.test.ts:chargesFee
`;

async function reqConn003A4(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-proj-'));
  try {
    fs.mkdirSync(path.join(dir, 'src'));
    fs.mkdirSync(path.join(dir, '__tests__'));
    fs.mkdirSync(path.join(dir, 'specs'));
    fs.writeFileSync(path.join(dir, 'src', 'fee.ts'), 'export function fee(a: number): number { return a + 1; }\n');
    fs.writeFileSync(path.join(dir, '__tests__', 'fee.test.ts'), "import { expect, it } from 'vitest';\nimport { fee } from '../src/fee';\n\nfunction chargesFee(): void { expect(fee(4)).toBe(5); }\n\nit('chargesFee', chargesFee);\n");
    fs.writeFileSync(path.join(dir, 'specs', 'jk.md'), SPEC);
    const cg = await SpecShip.init(dir);
    await cg.indexAll();
    cg.close();
    jk.state.artifacts = { 'reports/vitest.json': VITEST_REPORT };
    // Async spawn: the stub lives in this process, so a blocking spawn would starve it.
    const r = await runCli(['jenkins', 'run', '--path', dir, '--poll', '1', '--reports', 'reports/*.json', '--json'], {
      ...iso.env,
      SPECSHIP_JENKINS_BASE_URL: jk.url,
      SPECSHIP_JENKINS_USER: 'svc',
      SPECSHIP_JENKINS_TOKEN: TOKEN,
      SPECSHIP_JENKINS_JOB: 'payments/billing',
    });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
    const lane = JSON.parse(r.stdout);
    expect(lane.status).toBe('passed');
    expect(lane.promotedSpecs).toContain('REQ-JK-001');
    const after = await SpecShip.open(dir);
    try {
      const link = after.getSpecQueries().getLinksBySpec('REQ-JK-001').find((l) => l.kind === 'tests');
      expect(link?.state).toBe('verified');
      expect(JSON.stringify(link?.metadata ?? {})).toContain('vitest.json');
    } finally {
      after.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function reqConn003A5(): Promise<void> {
  const ok = await checkRelease('/nowhere', async () => ({ number: 7, result: 'SUCCESS', building: false }));
  expect(ok.status).toBe('ok');
  expect(ok.message).toContain('#7');
  const bad = await checkRelease('/nowhere', async () => ({ number: 8, result: 'FAILURE', building: false }));
  expect(bad.status).toBe('fail');
  expect(bad.message).toContain('#8');
  const none = await checkRelease('/nowhere', async () => null);
  expect(none.status).toBe('skipped');
  expect(none.message).toMatch(/no CI connector configured/);
  // The default reader uses the configured connector against the stub.
  process.env.SPECSHIP_JENKINS_BASE_URL = jk.url;
  process.env.SPECSHIP_JENKINS_USER = 'svc';
  process.env.SPECSHIP_JENKINS_TOKEN = TOKEN;
  process.env.SPECSHIP_JENKINS_JOB = 'payments/billing';
  try {
    const live = await checkRelease(dest);
    expect(live.status).toBe('ok');
    expect(live.message).toContain('#41');
  } finally {
    for (const k of ['BASE_URL', 'USER', 'TOKEN', 'JOB']) delete process.env[`SPECSHIP_JENKINS_${k}`];
  }
}

describe('REQ-CONN-003 — Jenkins', () => {
  it('REQ-CONN-003.A1: trigger with parameters, follow the queue, poll the build', reqConn003A1);
  it('REQ-CONN-003.A2: matching reports are downloaded; none archived is skipped', reqConn003A2);
  it('REQ-CONN-003.A3: SUCCESS passes, FAILURE/UNSTABLE fail, ABORTED/cancelled/timeout skip', reqConn003A3);
  it('REQ-CONN-003.A4: `specship jenkins run` ingests the report and the tests link becomes verified', reqConn003A4, 90_000);
  it('REQ-CONN-003.A5: the pulse release lane reads the last Jenkins build', reqConn003A5);
});
