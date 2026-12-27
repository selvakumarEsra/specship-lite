/**
 * CONN-DOC REQ-CONN-002 — the Bitbucket Data Center connector against a local
 * stub (never a real system).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BitbucketClient, bitbucketGitHost, buildBitbucketPrDescription } from '../../src/connectors/bitbucket';
import { raisePullRequest } from '../../src/jira/pull-request';
import { startBitbucketStub } from './fixtures/connector-stub-server';

const TOKEN = 'bb-token-ABCDEFGHIJ';
let bb: Awaited<ReturnType<typeof startBitbucketStub>>;
let client: BitbucketClient;

beforeEach(async () => {
  bb = await startBitbucketStub('PAY', 'billing');
  client = new BitbucketClient({ baseUrl: bb.url, token: TOKEN, project: 'PAY', repo: 'billing', targetBranch: 'develop' });
});
afterEach(async () => {
  await bb.close();
});

async function reqConn002A1(): Promise<void> {
  const pr = await client.createPullRequest({ branchName: 'feature/PROJ-7-req-demo-001-abc123', title: 'PROJ-7: Fee', description: 'body' });
  expect(pr.id).toBe(1);
  expect(pr.url).toBe(`${bb.url}/projects/PAY/repos/billing/pull-requests/1`);
  const [post] = bb.requestsFor('POST', '/rest/api/1.0/projects/PAY/repos/billing/pull-requests');
  expect(post.body.fromRef.id).toBe('refs/heads/feature/PROJ-7-req-demo-001-abc123');
  expect(post.body.toRef.id).toBe('refs/heads/develop');
  expect(post.body.fromRef.repository.slug).toBe('billing');
  expect(post.body.toRef.repository.project.key).toBe('PAY');
  expect(post.headers.authorization).toBe(`Bearer ${TOKEN}`);
}

function reqConn002A2(): void {
  const d = buildBitbucketPrDescription({
    issueKey: 'PROJ-7',
    requirement: 'REQ-DEMO-001',
    title: 'Charge a fee',
    reportSummary: 'Run completed; stages 9/9; approvals 2; tests 3 passed',
    scopeExpansion: ['src/extra.ts'],
    bypasses: [{ reason: 'INC-42 hotfix', at: '2026-12-28T00:00:00Z' }],
  });
  expect(d.split('\n')).toContain('Jira: PROJ-7');
  expect(d).toContain('## Quality report');
  expect(d).toContain('tests 3 passed');
  expect(d).toContain('## Edits outside the approved plan');
  expect(d).toContain('`src/extra.ts`');
  expect(d).toContain('## Bypassed checks');
  expect(d).toContain('INC-42 hotfix');
  expect(d).not.toContain(TOKEN);
}

async function reqConn002A3(): Promise<void> {
  await client.createPullRequest({ branchName: 'feature/x', title: 't', description: 'd' });
  bb.state.builds.abc123 = [{ state: 'SUCCESSFUL', key: 'a' }, { state: 'FAILED', key: 'b' }, { state: 'INPROGRESS', key: 'c' }];
  bb.approve(1, 'alice');
  let s = await client.pullRequestStatus(1);
  expect(s.approvals).toBe(1);
  expect(s.state).toBe('OPEN');
  expect(s.builds).toEqual({ successful: 1, failed: 1, inProgress: 1 });
  expect(s.merge).toEqual({ canMerge: false, vetoes: ['Requires 2 approvals'] });
  bb.approve(1, 'bob');
  bb.state.merge = { canMerge: true, vetoes: [] };
  s = await client.pullRequestStatus(1);
  expect(s.approvals).toBe(2);
  expect(s.reviewers.map((r) => r.status)).toEqual(['APPROVED', 'APPROVED']);
  expect(s.merge?.canMerge).toBe(true);
}

async function reqConn002A4(): Promise<void> {
  const host = bitbucketGitHost(client);
  const ok = await host.createPullRequest({ branchName: 'feature/dup', title: 't', body: 'b' });
  expect(ok.ok).toBe(true);
  const dup = await host.createPullRequest({ branchName: 'feature/dup', title: 't', body: 'b' });
  expect(dup.ok).toBe(false);
  if (!dup.ok) expect(dup.message).toMatch(/already exists/);
  const shellCalls: string[][] = [];
  const outcome = await raisePullRequest({
    repoRoot: '/repo',
    branchName: 'feature/dup',
    worktreePath: '/repo/wt',
    issueKey: 'PROJ-7',
    title: 't',
    body: 'b',
    gitHost: host,
    shell: (cmd, args) => {
      shellCalls.push([cmd, ...args]);
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.reason).toBe('create-failed');
  // Only the push ran; nothing touched the branch afterwards.
  expect(shellCalls).toEqual([['git', 'push', '-u', 'origin', 'feature/dup']]);
  // A server error is also { ok: false }, never a throw.
  bb.setRoute('POST /rest/api/1.0/projects/PAY/repos/billing/pull-requests', { status: 500 });
  const broken = await host.createPullRequest({ branchName: 'feature/other', title: 't', body: 'b' });
  expect(broken.ok).toBe(false);
}

describe('REQ-CONN-002 — Bitbucket Data Center', () => {
  it('REQ-CONN-002.A1: a pull request posts fromRef/toRef and returns id and URL', reqConn002A1);
  it('REQ-CONN-002.A2: the description carries the Jira key line, the report and bypasses', reqConn002A2);
  it('REQ-CONN-002.A3: status reads approvals, head-commit builds and the merge check', reqConn002A3);
  it('REQ-CONN-002.A4: a 409 or other error is { ok: false }; raisePullRequest reports create-failed', reqConn002A4);
});
