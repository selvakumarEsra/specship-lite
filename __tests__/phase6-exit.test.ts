/**
 * GATE-DOC REQ-GATE-009 — the Phase 6 exit, offline: one ticket goes from a
 * Jira key to a Bitbucket pull request with two approvals, and Jenkins
 * promotes its `tests` link to `verified`.
 *
 * Everything external is local: Jira, Bitbucket and Jenkins are stub servers
 * on 127.0.0.1, `origin` is a bare repository in a temp dir, and the headless
 * Gemini CLI is a fake binary (SPECSHIP_GEMINI_BIN) that writes the test in
 * stage 5 and the code in stage 6. The CLI is driven as a developer would:
 * start → approve --spec → build → approve.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile, spawnSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import SpecShip from '../src';
import { readWorkState } from '../src/guard/work-state';
import { BIN } from './helpers/telemetry-fixtures';
import { jiraIssue, startJiraStub, type JiraStub } from './jira/fixtures/jira-stub-server';
import { isolateConnectorEnv, startBitbucketStub, startJenkinsStub } from './connectors/fixtures/connector-stub-server';

const ROOT = path.join(__dirname, '..');
const vitestMissing = !fs.existsSync(path.join(ROOT, 'node_modules', 'vitest'));

const SPEC = `---
id: DEMO-DOC
title: Demo fees
jira_issue: PROJ-7
---

<!-- id: DEMO-DOC -->
# Demo fees

<!-- id: REQ-DEMO-001 -->
## The fee MUST be one more than the amount

A charge adds a flat fee of one to the amount.

properties: none — a one-line arithmetic fixture for the phase exit

implementations:
  - src/fee.ts:fee

verifies:
  - __tests__/fee.test.ts:chargesFee

## Acceptance
<!-- id: REQ-DEMO-001.A1 -->
- fee(4) is 5.
`;

const TEST_FILE = "import { expect, it } from 'vitest';\nimport { fee } from '../src/fee';\n\nfunction chargesFee(): void { expect(fee(4)).toBe(5); }\n\nit('REQ-DEMO-001.A1: chargesFee', chargesFee);\n";
const SRC_FILE = 'export function fee(amount: number): number {\n  return amount + 1;\n}\n';

let tmp: string;
let proj: string;
let remote: string;
let binDir: string;
let jira: JiraStub;
let bb: Awaited<ReturnType<typeof startBitbucketStub>>;
let jk: Awaited<ReturnType<typeof startJenkinsStub>>;
let iso: ReturnType<typeof isolateConnectorEnv>;
let env: Record<string, string>;
const states: string[] = [];
const log: string[] = [];

function git(args: string[], cwd = proj): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf-8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Async so the in-process stubs keep answering while the CLI runs. */
function cli(args: string[]): Promise<{ status: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], { cwd: proj, env: { ...process.env, ...env }, timeout: 240_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = `${stdout}${stderr}`;
      log.push(`$ specship ${args.join(' ')}\n${out}`);
      resolve({ status: err ? Number((err as { code?: number }).code ?? 1) : 0, out });
    });
  });
}

function fakeGemini(file: string): void {
  // Reads the stage prompt on stdin; stage 5 writes the test, stage 6 the code.
  fs.writeFileSync(
    file,
    `#!${process.execPath}
const fs = require('fs'), path = require('path');
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  let said = 'nothing to do';
  if (input.includes('STAGE 5 — TESTS FIRST')) {
    fs.mkdirSync('__tests__', { recursive: true });
    fs.writeFileSync(path.join('__tests__', 'fee.test.ts'), ${JSON.stringify(TEST_FILE)});
    said = 'wrote __tests__/fee.test.ts';
  } else if (input.includes('STAGE 6 — IMPLEMENT')) {
    fs.mkdirSync('src', { recursive: true });
    fs.writeFileSync(path.join('src', 'fee.ts'), ${JSON.stringify(SRC_FILE)});
    said = 'wrote src/fee.ts';
  } else if (input.includes('STAGE 9 — REVIEW')) {
    said = 'REQ-DEMO-001.A1: satisfied — fee adds one.';
  }
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  out({ type: 'init', session_id: 'fake', model: 'gemini-fake' });
  out({ type: 'message', role: 'assistant', content: said, delta: true });
  out({ type: 'result', status: 'success', stats: { duration_ms: 1 } });
});
`,
  );
  fs.chmodSync(file, 0o755);
}

beforeAll(async () => {
  if (vitestMissing) return;
  iso = isolateConnectorEnv();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phase6-exit-'));
  proj = path.join(tmp, 'billing');
  remote = path.join(tmp, 'origin.git');
  binDir = path.join(tmp, 'bin');
  fs.mkdirSync(proj);
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(binDir, 'specship'), `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`, { mode: 0o755 });
  fakeGemini(path.join(binDir, 'gemini'));

  jira = await startJiraStub();
  jira.setRoute('GET /rest/api/2/issue/*/transitions', { status: 200, body: { transitions: [{ id: '11', name: 'In Progress' }, { id: '21', name: 'In Review' }] } });
  jira.setRoute('GET /rest/api/2/issue/*', { status: 200, body: jiraIssue({ key: 'PROJ-7', summary: 'Charge a flat fee', issueType: 'Story', description: '- a charge adds one' }) });
  bb = await startBitbucketStub('PAY', 'billing');
  jk = await startJenkinsStub('/job/payments/job/billing');

  env = {
    ...iso.env,
    PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
    SPECSHIP_GEMINI_BIN: path.join(binDir, 'gemini'),
    SPECSHIP_WORKFLOW_AGENT: 'gemini',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Dev',
    GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'Dev',
    GIT_COMMITTER_EMAIL: 'dev@example.com',
    SPECSHIP_JIRA_BASE_URL: jira.url,
    SPECSHIP_JIRA_PAT: 'jira-pat-SECRET-1',
    SPECSHIP_JIRA_DEPLOYMENT: 'datacenter',
    SPECSHIP_BITBUCKET_BASE_URL: bb.url,
    SPECSHIP_BITBUCKET_TOKEN: 'bb-token-SECRET-2',
    SPECSHIP_BITBUCKET_PROJECT: 'PAY',
    SPECSHIP_BITBUCKET_REPO: 'billing',
    SPECSHIP_JENKINS_BASE_URL: jk.url,
    SPECSHIP_JENKINS_USER: 'svc',
    SPECSHIP_JENKINS_TOKEN: 'jenkins-token-SECRET-3',
    SPECSHIP_JENKINS_JOB: 'payments/billing',
    SPECSHIP_NO_UPDATE_CHECK: '1',
  };
  delete process.env.GEMINI_CLI;

  // The project: a vitest package with the spec and nothing implemented yet.
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'billing', private: true, type: 'module', devDependencies: { vitest: '*' } }, null, 2));
  fs.mkdirSync(path.join(proj, 'specs'));
  fs.writeFileSync(path.join(proj, 'specs', 'demo.md'), SPEC);
  fs.writeFileSync(path.join(proj, '.gitignore'), '.specship/\n');
  // Committed as a symlink so every worktree reuses this checkout's vitest.
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(proj, 'node_modules'), 'dir');
  git(['init', '-q', '-b', 'main']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'initial']);
  git(['init', '-q', '--bare', remote], tmp);
  git(['remote', 'add', 'origin', remote]);
  git(['push', '-q', '-u', 'origin', 'main']);

  const cg = await SpecShip.init(proj);
  await cg.indexAll();
  cg.close();
}, 120_000);

afterAll(async () => {
  if (vitestMissing) return;
  await jira.close();
  await bb.close();
  await jk.close();
  iso.restore();
  if (process.env.SPECSHIP_KEEP_EXIT_TMP) {
    fs.writeFileSync(path.join(tmp, 'cli.log'), log.join('\n\n'));
  } else {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function note(): void {
  states.push(readWorkState(proj).state);
}

async function step(args: string[]): Promise<string> {
  const r = await cli(args);
  expect(r.status, r.out).toBe(0);
  note();
  return r.out;
}

async function reqGate009A1(): Promise<void> {
  // Git guard hooks on, so the push in stage 12 passes through layer 3.
  await step(['guard', 'install-git-hooks', '--path', proj]);

  const started = await step(['start', 'PROJ-7', '--spec', 'REQ-DEMO-001', '--path', proj]);
  expect(started).toContain('Fetched PROJ-7');
  await step(['approve', '--spec', 'REQ-DEMO-001', '--path', proj]);
  const built = await step(['build', 'REQ-DEMO-001', '--path', proj]);
  expect(built).toMatch(/paused/);
  const paused = readWorkState(proj);
  expect(paused.state).toBe('awaiting-final');
  expect(paused.reportSummary).toBeTruthy();
  await step(['approve', '--comment', 'diff and report look right', '--path', proj]);

  const s = readWorkState(proj);
  expect(states).toEqual(['idle', 'speccing', 'approved', 'awaiting-final', 'shipped']);
  // The build passed through building on its way to awaiting-final.
  expect(s.history.map((h) => h.to)).toEqual(expect.arrayContaining(['speccing', 'approved', 'building', 'awaiting-final', 'shipped']));
  expect(s.branch).toMatch(/^feature\/PROJ-7-req-demo-001-/);

  // The bare remote holds the branch with the code and the test.
  const files = git(['ls-tree', '-r', '--name-only', s.branch!], remote).split('\n');
  expect(files).toEqual(expect.arrayContaining(['src/fee.ts', '__tests__/fee.test.ts', 'specs/demo.md']));

  // Bitbucket received one pull request titled with the key, carrying the report.
  expect(bb.state.prs).toHaveLength(1);
  const pr = bb.state.prs[0];
  expect(pr.title.startsWith('PROJ-7: ')).toBe(true);
  expect(pr.fromRef).toBe(`refs/heads/${s.branch}`);
  expect(pr.description).toContain('Jira: PROJ-7');
  expect(pr.description).toContain('## Quality report');
  expect(pr.description).toContain(paused.reportSummary!.split('\n')[0]);
  expect(s.pullRequest?.id).toBe(1);

  // Jira received the in-review transition.
  const posts = jira.requestsFor('POST', '/rest/api/2/issue/*/transitions');
  expect(posts.map((r) => r.body?.transition?.id)).toContain('21');

  // Two reviewers approve; the status read shows both.
  bb.approve(1, 'alice');
  bb.approve(1, 'bob');
  bb.state.merge = { canMerge: true, vetoes: [] };
  const status = JSON.parse(await step(['bitbucket', 'pr', '1', '--json', '--path', proj]));
  expect(status.approvals).toBe(2);
  const work = JSON.parse(await step(['work', '--json', '--path', proj]));
  expect(work.pullRequest.review.approvals).toBe(2);
}

async function reqGate009A2(): Promise<void> {
  const s = readWorkState(proj);
  // The reviewers merged the pull request: the main checkout takes the branch.
  git(['fetch', '-q', 'origin', s.branch!]);
  git(['merge', '-q', '--ff-only', 'FETCH_HEAD']);
  await step(['sync', proj]);

  // Jenkins builds main and archives the vitest JSON report.
  jk.state.artifacts = {
    'reports/vitest.json': JSON.stringify({
      testResults: [
        { name: '__tests__/fee.test.ts', status: 'passed', assertionResults: [{ title: 'REQ-DEMO-001.A1: chargesFee', fullName: 'REQ-DEMO-001.A1: chargesFee', status: 'passed', failureMessages: [] }] },
      ],
    }),
  };
  const run = JSON.parse(await step(['jenkins', 'run', '--path', proj, '--poll', '1', '--json']));
  expect(run.status).toBe('passed');
  expect(run.promotedSpecs).toContain('REQ-DEMO-001');

  const cg = await SpecShip.open(proj);
  try {
    const link = cg.getSpecQueries().getLinksBySpec('REQ-DEMO-001').find((l) => l.kind === 'tests');
    expect(link?.state).toBe('verified');
    expect(JSON.stringify(link?.metadata ?? {})).toContain('vitest.json');
  } finally {
    cg.close();
  }

  // Only the local stubs were contacted, and no credential reached a log.
  for (const stub of [jira, bb, jk]) {
    expect(stub.requests.length).toBeGreaterThan(0);
    expect(stub.requests.every((r) => r.headers.host === `127.0.0.1:${new URL(stub.url).port}`)).toBe(true);
  }
  for (const v of Object.values(env).filter((x) => x.includes('SECRET'))) {
    expect(log.join('\n')).not.toContain(v);
  }
  // The guard log recorded no failure along the way.
  const events = path.join(proj, '.specship', 'session', 'guard-events.jsonl');
  const lines = fs.existsSync(events) ? fs.readFileSync(events, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  expect(lines.filter((e) => e.type === 'guard_error')).toEqual([]);
}

describe.skipIf(vitestMissing)('REQ-GATE-009 — the Phase 6 exit against local stubs', () => {
  it('REQ-GATE-009.A1: PROJ-7 goes speccing → approved → building → awaiting-final → shipped with a two-approval PR', reqGate009A1, 600_000);
  it('REQ-GATE-009.A2: Jenkins promotes the tests link to verified; only the stubs were contacted', reqGate009A2, 240_000);
});
