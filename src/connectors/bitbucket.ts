/**
 * Bitbucket Data Center connector (CONN-DOC, REQ-CONN-002).
 *
 * Data Center REST API only (`/rest/api/1.0`, `/rest/build-status/1.0`) with
 * an HTTP access token sent as Bearer — no Cloud variant, no OAuth. It is the
 * `GitHostConnector` `raisePullRequest` (REQ-JIRA-006) takes, and it reads a
 * pull request's reviews, build results and merge check back.
 */

import { ConnectorHttp } from './http';
import { resolveConnectorSettings, type ConnectorSettings } from './config';
import { ConnectorError } from './types';
import type { GitHostConnector } from '../jira/pull-request';

export interface BitbucketPullRequest {
  id: number;
  url: string;
}

export interface BitbucketPrStatus {
  id: number;
  state: string;
  title: string;
  approvals: number;
  reviewers: Array<{ name: string; approved: boolean; status: string }>;
  headCommit?: string;
  builds: { successful: number; failed: number; inProgress: number };
  merge?: { canMerge: boolean; vetoes: string[] };
}

export class BitbucketClient {
  readonly http: ConnectorHttp;
  readonly project: string;
  readonly repo: string;
  readonly targetBranch: string;

  constructor(settings: Pick<ConnectorSettings, 'baseUrl' | 'token' | 'caCertPath' | 'insecureTls' | 'timeoutMs'> & {
    project: string;
    repo: string;
    targetBranch?: string;
  }) {
    this.http = new ConnectorHttp({
      system: 'Bitbucket Data Center',
      baseUrl: settings.baseUrl,
      authHeader: `Bearer ${settings.token}`,
      secrets: [settings.token],
      caCertPath: settings.caCertPath,
      insecureTls: settings.insecureTls,
      timeoutMs: settings.timeoutMs,
    });
    this.project = settings.project;
    this.repo = settings.repo;
    this.targetBranch = settings.targetBranch || 'main';
  }

  static fromConfig(cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): BitbucketClient {
    const s = resolveConnectorSettings('bitbucket', cwd, env);
    return new BitbucketClient({ ...s, project: s.project!, repo: s.repo! });
  }

  private repoPath(): string {
    return `/rest/api/1.0/projects/${encodeURIComponent(this.project)}/repos/${encodeURIComponent(this.repo)}`;
  }

  /** Read-only probe: the configured repository (REQ-CONN-005). */
  async testConnection(): Promise<{ ok: true; repository: string }> {
    const body = await this.http.getJson<any>(this.repoPath());
    const name = String(body?.project?.key ?? this.project) + '/' + String(body?.slug ?? this.repo);
    return { ok: true, repository: name };
  }

  private repoRef(): Record<string, unknown> {
    return { slug: this.repo, project: { key: this.project } };
  }

  /** Open a pull request from `branchName` to the target branch (REQ-CONN-002.A1). */
  async createPullRequest(input: { branchName: string; title: string; description: string }): Promise<BitbucketPullRequest> {
    const res = await this.http.request('POST', `${this.repoPath()}/pull-requests`, {
      json: {
        title: input.title,
        description: input.description,
        state: 'OPEN',
        open: true,
        closed: false,
        fromRef: { id: `refs/heads/${input.branchName}`, repository: this.repoRef() },
        toRef: { id: `refs/heads/${this.targetBranch}`, repository: this.repoRef() },
        locked: false,
      },
    });
    const body = this.http.parseJson<any>(res);
    const id = Number(body?.id);
    if (!Number.isFinite(id)) throw new ConnectorError('protocol', 'Bitbucket did not return a pull request id.');
    const href = body?.links?.self?.[0]?.href;
    const url = typeof href === 'string' ? href : `${this.http.baseUrl}/projects/${this.project}/repos/${this.repo}/pull-requests/${id}`;
    return { id, url };
  }

  /** Reviews, head-commit builds and the merge check (REQ-CONN-002.A3). */
  async pullRequestStatus(id: number): Promise<BitbucketPrStatus> {
    const pr = await this.http.getJson<any>(`${this.repoPath()}/pull-requests/${id}`);
    const reviewers = (Array.isArray(pr?.reviewers) ? pr.reviewers : []).map((r: any) => ({
      name: String(r?.user?.name ?? r?.user?.slug ?? ''),
      approved: r?.approved === true || r?.status === 'APPROVED',
      status: String(r?.status ?? (r?.approved ? 'APPROVED' : 'UNAPPROVED')),
    }));
    const headCommit: string | undefined = typeof pr?.fromRef?.latestCommit === 'string' ? pr.fromRef.latestCommit : undefined;
    const builds = { successful: 0, failed: 0, inProgress: 0 };
    if (headCommit) {
      const bs = await this.http.getJson<any>(`/rest/build-status/1.0/commits/${encodeURIComponent(headCommit)}`);
      for (const v of Array.isArray(bs?.values) ? bs.values : []) {
        if (v?.state === 'SUCCESSFUL') builds.successful++;
        else if (v?.state === 'FAILED') builds.failed++;
        else if (v?.state === 'INPROGRESS') builds.inProgress++;
      }
    }
    let merge: BitbucketPrStatus['merge'];
    try {
      const m = await this.http.getJson<any>(`${this.repoPath()}/pull-requests/${id}/merge`);
      merge = {
        canMerge: m?.canMerge === true,
        vetoes: (Array.isArray(m?.vetoes) ? m.vetoes : []).map((v: any) => String(v?.summaryMessage ?? v?.detailedMessage ?? '')).filter(Boolean),
      };
    } catch (err) {
      if (!(err instanceof ConnectorError) || (err.kind !== 'permission' && err.kind !== 'not-found')) throw err;
      merge = undefined; // the token may not see the merge check; status is still useful
    }
    return {
      id,
      state: String(pr?.state ?? 'UNKNOWN'),
      title: String(pr?.title ?? ''),
      approvals: reviewers.filter((r: { approved: boolean }) => r.approved).length,
      reviewers,
      headCommit,
      builds,
      merge,
    };
  }
}

/**
 * The PR description (REQ-CONN-002.A2): the Jira key on its own line — what
 * Jira's development panel matches — then the quality report summary, any
 * edits outside the plan and any bypassed commit. No credential is embedded.
 */
export function buildBitbucketPrDescription(input: {
  issueKey?: string;
  requirement?: string;
  title?: string;
  reportSummary?: string;
  scopeExpansion?: string[];
  bypasses?: Array<{ reason: string; at: string }>;
}): string {
  const lines: string[] = [];
  const subject = input.requirement ? `${input.requirement}${input.title ? `: ${input.title}` : ''}` : input.title ?? '';
  lines.push(`Implements ${input.issueKey ?? subject}${input.issueKey && subject ? ` (${subject})` : ''}.`, '');
  if (input.issueKey) lines.push(`Jira: ${input.issueKey}`, '');
  lines.push('## Quality report', '', input.reportSummary?.trim() || '_No quality report was built for this run._', '');
  if (input.scopeExpansion && input.scopeExpansion.length > 0) {
    lines.push('## Edits outside the approved plan', '', ...input.scopeExpansion.map((p) => `- \`${p}\``), '');
  }
  if (input.bypasses && input.bypasses.length > 0) {
    lines.push('## Bypassed checks', '', ...input.bypasses.map((b) => `- ${b.at}: ${b.reason}`), '');
  }
  lines.push('Raised by SpecShip after approval 2. Jenkins runs the full tier; the merge check stays red until it passes.');
  return lines.join('\n');
}

/**
 * Adapt a client to the `GitHostConnector` seam (REQ-CONN-002.A4): errors come
 * back as `{ ok: false }` with a reason, never thrown, so `raisePullRequest`
 * reports `create-failed` and leaves the branch intact.
 */
export function bitbucketGitHost(client: BitbucketClient): GitHostConnector & { lastPullRequest?: BitbucketPullRequest } {
  const host: GitHostConnector & { lastPullRequest?: BitbucketPullRequest } = {
    name: 'Bitbucket Data Center',
    async createPullRequest(input) {
      try {
        const pr = await client.createPullRequest({ branchName: input.branchName, title: input.title, description: input.body });
        host.lastPullRequest = pr;
        return { ok: true, url: pr.url };
      } catch (err) {
        if (err instanceof ConnectorError && err.kind === 'conflict') {
          return { ok: false, message: `a pull request for "${input.branchName}" already exists (${err.message})` };
        }
        return { ok: false, message: err instanceof ConnectorError ? `${err.kind}: ${err.message}` : String(err) };
      }
    },
  };
  return host;
}
